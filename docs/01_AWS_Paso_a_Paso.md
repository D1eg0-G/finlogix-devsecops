# Documento 1 – AWS paso a paso (FinLogix Austral SpA)

**Cubre:** AWS Academy, plantillas CloudFormation completas, despliegue, verificación, Pruebas 2, 3 y 4, evidencias, costos y limpieza.
**No cubre (está en el Documento 2):** GitHub, código de la app, pipeline, Prueba 1 (Shift-Left) y redacción del informe.

---

## 0. Cómo encaja con el Documento 2

Estos son los "acuerdos" entre ambos documentos. Si cambias uno, cambia el otro:

| Elemento | Valor |
|---|---|
| Región | `us-east-1` (AZ `us-east-1a` y `us-east-1b`) |
| Stack de repositorios | `finlogix-ecr` (archivo `infra/ecr.yaml`) |
| Stack principal | `finlogix-stack` (archivo `infra/template.yaml`) |
| Puerto Frontend (Nginx no-root) | `8080` |
| Puerto Backend (API) | `8000` |
| Repos ECR | `finlogix/backend` y `finlogix/frontend` |
| Parámetros de imagen | `BackendImage` y `FrontendImage` (URI completa con tag) |
| Secreto de login (JSON) | `{"username":"operador","password":"<generada>"}` |
| Secreto JWT (JSON) | `{"jwt_secret":"<generado>"}` |
| Variables que recibe el contenedor backend | `AWS_REGION`, `LOGIN_SECRET_ARN`, `JWT_SECRET_ARN` |
| Rutas ALB | `/` → Frontend · `/api/*` → Backend · `/health` → Backend |

**Orden global del trabajo:**
1. Preparar AWS Academy y comprobar permisos (sección 1).
2. Escribir y validar las plantillas (secciones 3–5).
3. Tener la app lista y el pipeline listo (Documento 2).
4. Desplegar con el pipeline (sección 6). Los comandos manuales son solo para depurar.
5. Verificar y ejecutar Pruebas 2, 3 y 4 (secciones 7–9) en **una sola sesión del lab**.
6. Capturar evidencias (sección 10) y limpiar (sección 11).

---

## 1. Preparar AWS Academy

### 1.1 Iniciar el lab y obtener credenciales
1. Entra a tu curso en AWS Academy → **Learner Lab** → **Start Lab**. Espera el círculo verde.
2. Abre **AWS Details** → **Show** en "AWS CLI". Copia las tres líneas (`aws_access_key_id`, `aws_secret_access_key`, `aws_session_token`).
3. Pégalas en `~/.aws/credentials` bajo `[default]` (en Windows: `C:\Users\<tu_usuario>\.aws\credentials`).
4. Región por defecto:
   ```bash
   aws configure set region us-east-1
   aws sts get-caller-identity
   ```
   Debe responder con tu cuenta y un ARN tipo `assumed-role/voclabs/...`.

> Las credenciales **cambian en cada sesión** (≈4 h). Cada vez que reinicies el lab hay que repetir el paso 3 y actualizar los 3 secrets en GitHub (Documento 2, sección 1.4).

> Los comandos de este documento están en bash. En Windows usa **Git Bash** o **WSL**. En PowerShell las variables se escriben `$env:NOMBRE` y la sintaxis cambia.

### 1.2 Comprobar qué permite tu cuenta (haz esto el primer día)

```bash
# ¿Existe el rol/perfil preconfigurado del lab?
aws iam get-instance-profile --instance-profile-name LabInstanceProfile \
  --query "InstanceProfile.Roles[0].RoleName" --output text

# ¿Puedo crear roles IAM propios? (si da AccessDenied -> usar LabInstanceProfile)
aws iam create-role --role-name test-finlogix \
  --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
aws iam delete-role --role-name test-finlogix      # solo si el anterior funcionó

# ¿Funcionan los servicios que usaré?
aws ecr describe-repositories
aws secretsmanager list-secrets
aws cloudtrail describe-trails
aws ssm describe-instance-information
```

Anota los resultados. Decisiones según lo que veas:

| Resultado | Decisión |
|---|---|
| `create-role` da **AccessDenied** | `UseLabInstanceProfile=true` (valor por defecto). Documenta la limitación en el Paso 1 del informe. |
| `create-role` funciona | Puedes usar `UseLabInstanceProfile=false` y la plantilla creará un rol de **mínimo privilegio propio** (mejor evidencia para AC-6). |
| CloudTrail da error al crear trails | `CreateTrail=false` y usa **Event History** (viene activo siempre). Documéntalo como limitación. |
| ECR o Secrets Manager denegados | Avisa al docente; es poco probable. Alternativa: SSM Parameter Store + GHCR. |

### 1.3 Reglas del entorno que conviene recordar
- No crees recursos a mano: todo por CloudFormation. La consola se usa solo para **mirar y capturar pantallas**.
- No hay MFA sobre la cuenta del lab. Descríbelo en el informe como control diseñado (IA-2) y justifica la limitación.
- Evita NAT Gateway (cobra por hora). Esta guía usa subredes de aplicación con salida por Internet Gateway y Security Groups encadenados.
- Los créditos se consumen con ALB, EC2 y direcciones IPv4 públicas. Haz las pruebas en una sola sesión y limpia al terminar (sección 11).

---

## 2. Arquitectura que vas a desplegar

```
                         Internet
                            │ :80
                ┌───────────▼───────────┐
                │  ALB (AlbSG)          │  subredes públicas 10.20.1.0/24 (1a) y 10.20.2.0/24 (1b)
                └───┬───────────────┬───┘
   "/" → :8080      │               │   "/api/*" y "/health" → :8000
        ┌───────────▼───┐       ┌───▼───────────┐
        │ EC2 AppA (1a) │       │ EC2 AppB (1b) │   subredes de aplicación 10.20.11.0/24 y 10.20.12.0/24
        │ AppSG         │       │ AppSG         │   AppSG solo acepta tráfico desde AlbSG
        │ Frontend+API  │       │ Frontend+API  │
        └──┬────┬───────┘       └────┬────┬─────┘
           │    └────── Secrets Manager (login, JWT)
           └─────────── ECR (imágenes) · S3 AppBucket (respaldos) · CloudTrail → S3 LogsBucket
```

**Direccionamiento:**

| Red | CIDR | AZ |
|---|---|---|
| VPC | 10.20.0.0/16 | – |
| Pública A (ALB) | 10.20.1.0/24 | us-east-1a |
| Pública B (ALB) | 10.20.2.0/24 | us-east-1b |
| Aplicación A | 10.20.11.0/24 | us-east-1a |
| Aplicación B | 10.20.12.0/24 | us-east-1b |

**Decisión de diseño (menciónala en el informe):** las instancias están en subredes de aplicación con IP pública solo para poder salir a Internet (Docker, ECR) sin pagar NAT. Quedan "aisladas mediante Security Groups encadenados", que es lo que permite el enunciado: `AppSG` solo acepta tráfico desde `AlbSG`, sin SSH y sin `0.0.0.0/0`.
Alternativa más pura (mayor costo): subredes privadas + NAT Gateway o VPC Endpoints. Déjala como mejora en el Paso 6.

---

## 3. Plantilla 1: repositorios ECR (`infra/ecr.yaml`)

Se separa en otro stack para resolver el problema del "huevo y la gallina": las instancias necesitan imágenes ya publicadas al arrancar.

```yaml
AWSTemplateFormatVersion: '2010-09-09'
Description: FinLogix Austral - Repositorios ECR para Frontend y Backend

Parameters:
  ProjectName:
    Type: String
    Default: finlogix
    AllowedPattern: '^[a-z0-9-]{3,20}$'

Resources:
  BackendRepo:
    Type: AWS::ECR::Repository
    Properties:
      RepositoryName: !Sub '${ProjectName}/backend'
      ImageTagMutability: IMMUTABLE
      EmptyOnDelete: true
      ImageScanningConfiguration:
        ScanOnPush: true
      EncryptionConfiguration:
        EncryptionType: AES256
      LifecyclePolicy:
        LifecyclePolicyText: |
          {"rules":[{"rulePriority":1,"description":"Conservar ultimas 10","selection":{"tagStatus":"any","countType":"imageCountMoreThan","countNumber":10},"action":{"type":"expire"}}]}

  FrontendRepo:
    Type: AWS::ECR::Repository
    Properties:
      RepositoryName: !Sub '${ProjectName}/frontend'
      ImageTagMutability: IMMUTABLE
      EmptyOnDelete: true
      ImageScanningConfiguration:
        ScanOnPush: true
      EncryptionConfiguration:
        EncryptionType: AES256
      LifecyclePolicy:
        LifecyclePolicyText: |
          {"rules":[{"rulePriority":1,"description":"Conservar ultimas 10","selection":{"tagStatus":"any","countType":"imageCountMoreThan","countNumber":10},"action":{"type":"expire"}}]}

Outputs:
  BackendRepoUri:
    Value: !GetAtt BackendRepo.RepositoryUri
  FrontendRepoUri:
    Value: !GetAtt FrontendRepo.RepositoryUri
```

Notas:
- `IMMUTABLE` impide sobrescribir un tag: por eso el pipeline etiqueta con el hash del commit.
- `EmptyOnDelete` permite borrar el stack aunque haya imágenes (necesita un `cfn-lint` reciente: `pip install -U cfn-lint`).

---

## 4. Plantilla 2: plataforma principal (`infra/template.yaml`)

Copia completa. Los comentarios `Metadata: checkov: skip` son justificaciones para hallazgos que no se pueden o no conviene corregir en el lab (ver sección 5.2).

```yaml
AWSTemplateFormatVersion: '2010-09-09'
Description: FinLogix Austral SpA - Plataforma Multi-AZ (VPC, ALB, 2 EC2, Secrets Manager, S3, CloudTrail)

Parameters:
  ProjectName:
    Type: String
    Default: finlogix
    AllowedPattern: '^[a-z0-9-]{3,20}$'
  AzA:
    Type: String
    Default: us-east-1a
  AzB:
    Type: String
    Default: us-east-1b
  LatestAmiId:
    Type: AWS::SSM::Parameter::Value<AWS::EC2::Image::Id>
    Default: /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64
  InstanceType:
    Type: String
    Default: t3.small
    AllowedValues: [t3.micro, t3.small, t3.medium]
  BackendImage:
    Type: String
    Description: URI completa con tag, ej. 123456789012.dkr.ecr.us-east-1.amazonaws.com/finlogix/backend:abc123
  FrontendImage:
    Type: String
    Description: URI completa con tag del frontend
  UseLabInstanceProfile:
    Type: String
    Default: 'true'
    AllowedValues: ['true', 'false']
    Description: true = usar LabInstanceProfile de AWS Academy; false = crear rol propio de minimo privilegio
  LabInstanceProfileName:
    Type: String
    Default: LabInstanceProfile
  CreateTrail:
    Type: String
    Default: 'true'
    AllowedValues: ['true', 'false']

Conditions:
  UseLab: !Equals [!Ref UseLabInstanceProfile, 'true']
  CreateOwnRole: !Equals [!Ref UseLabInstanceProfile, 'false']
  DeployTrail: !Equals [!Ref CreateTrail, 'true']

Resources:
  # ======================= RED =======================
  Vpc:
    Type: AWS::EC2::VPC
    Metadata:
      checkov:
        skip:
          - id: CKV2_AWS_11
            comment: "VPC Flow Logs requiere rol IAM propio; no disponible en AWS Academy. Se declara como mejora (Paso 6)."
          - id: CKV2_AWS_12
            comment: "El SG default de la VPC no se gestiona desde CloudFormation; no se usa en ningun recurso."
    Properties:
      CidrBlock: 10.20.0.0/16
      EnableDnsSupport: true
      EnableDnsHostnames: true
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-vpc' }]

  Igw:
    Type: AWS::EC2::InternetGateway
    Properties:
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-igw' }]

  IgwAttach:
    Type: AWS::EC2::VPCGatewayAttachment
    Properties:
      VpcId: !Ref Vpc
      InternetGatewayId: !Ref Igw

  PublicSubnetA:
    Type: AWS::EC2::Subnet
    Properties:
      VpcId: !Ref Vpc
      CidrBlock: 10.20.1.0/24
      AvailabilityZone: !Ref AzA
      MapPublicIpOnLaunch: false
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-public-a' }]

  PublicSubnetB:
    Type: AWS::EC2::Subnet
    Properties:
      VpcId: !Ref Vpc
      CidrBlock: 10.20.2.0/24
      AvailabilityZone: !Ref AzB
      MapPublicIpOnLaunch: false
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-public-b' }]

  AppSubnetA:
    Type: AWS::EC2::Subnet
    Properties:
      VpcId: !Ref Vpc
      CidrBlock: 10.20.11.0/24
      AvailabilityZone: !Ref AzA
      MapPublicIpOnLaunch: false
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-app-a' }]

  AppSubnetB:
    Type: AWS::EC2::Subnet
    Properties:
      VpcId: !Ref Vpc
      CidrBlock: 10.20.12.0/24
      AvailabilityZone: !Ref AzB
      MapPublicIpOnLaunch: false
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-app-b' }]

  PublicRt:
    Type: AWS::EC2::RouteTable
    Properties:
      VpcId: !Ref Vpc
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-public-rt' }]

  PublicDefaultRoute:
    Type: AWS::EC2::Route
    DependsOn: IgwAttach
    Properties:
      RouteTableId: !Ref PublicRt
      DestinationCidrBlock: 0.0.0.0/0
      GatewayId: !Ref Igw

  PublicRtAssocA:
    Type: AWS::EC2::SubnetRouteTableAssociation
    Properties:
      SubnetId: !Ref PublicSubnetA
      RouteTableId: !Ref PublicRt

  PublicRtAssocB:
    Type: AWS::EC2::SubnetRouteTableAssociation
    Properties:
      SubnetId: !Ref PublicSubnetB
      RouteTableId: !Ref PublicRt

  AppRt:
    Type: AWS::EC2::RouteTable
    Properties:
      VpcId: !Ref Vpc
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-app-rt' }]

  # En una version con NAT Gateway, esta ruta apuntaria al NAT en vez del IGW
  AppDefaultRoute:
    Type: AWS::EC2::Route
    DependsOn: IgwAttach
    Properties:
      RouteTableId: !Ref AppRt
      DestinationCidrBlock: 0.0.0.0/0
      GatewayId: !Ref Igw

  AppRtAssocA:
    Type: AWS::EC2::SubnetRouteTableAssociation
    Properties:
      SubnetId: !Ref AppSubnetA
      RouteTableId: !Ref AppRt

  AppRtAssocB:
    Type: AWS::EC2::SubnetRouteTableAssociation
    Properties:
      SubnetId: !Ref AppSubnetB
      RouteTableId: !Ref AppRt

  # ======================= SECURITY GROUPS ENCADENADOS =======================
  AlbSG:
    Type: AWS::EC2::SecurityGroup
    Metadata:
      checkov:
        skip:
          - id: CKV_AWS_260
            comment: "El ALB es el unico punto publico por diseno. HTTPS/WAF queda como mejora (Paso 6)."
    Properties:
      GroupDescription: ALB publico - HTTP desde Internet, salida solo hacia AppSG
      VpcId: !Ref Vpc
      SecurityGroupIngress:
        - IpProtocol: tcp
          FromPort: 80
          ToPort: 80
          CidrIp: 0.0.0.0/0
          Description: HTTP publico hacia el ALB
      SecurityGroupEgress:
        - IpProtocol: tcp
          FromPort: 8080
          ToPort: 8080
          DestinationSecurityGroupId: !Ref AppSG
          Description: ALB hacia Frontend
        - IpProtocol: tcp
          FromPort: 8000
          ToPort: 8000
          DestinationSecurityGroupId: !Ref AppSG
          Description: ALB hacia Backend
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-alb-sg' }]

  AppSG:
    Type: AWS::EC2::SecurityGroup
    Properties:
      GroupDescription: Nodos de aplicacion - solo trafico desde el SG del ALB
      VpcId: !Ref Vpc
      SecurityGroupEgress:
        - IpProtocol: tcp
          FromPort: 443
          ToPort: 443
          CidrIp: 0.0.0.0/0
          Description: HTTPS saliente (ECR, Secrets Manager, SSM, repositorios del SO)
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-app-sg' }]

  # Reglas de entrada separadas para evitar dependencia circular entre AlbSG y AppSG
  AppIngressFront:
    Type: AWS::EC2::SecurityGroupIngress
    Properties:
      GroupId: !Ref AppSG
      IpProtocol: tcp
      FromPort: 8080
      ToPort: 8080
      SourceSecurityGroupId: !Ref AlbSG
      Description: Frontend solo desde el ALB

  AppIngressBack:
    Type: AWS::EC2::SecurityGroupIngress
    Properties:
      GroupId: !Ref AppSG
      IpProtocol: tcp
      FromPort: 8000
      ToPort: 8000
      SourceSecurityGroupId: !Ref AlbSG
      Description: Backend solo desde el ALB

  # ======================= IDENTIDAD (solo si UseLabInstanceProfile=false) =======================
  InstanceRole:
    Type: AWS::IAM::Role
    Condition: CreateOwnRole
    Properties:
      AssumeRolePolicyDocument:
        Version: '2012-10-17'
        Statement:
          - Effect: Allow
            Principal: { Service: ec2.amazonaws.com }
            Action: sts:AssumeRole
      ManagedPolicyArns:
        - arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
      Policies:
        - PolicyName: finlogix-app-minimo-privilegio
          PolicyDocument:
            Version: '2012-10-17'
            Statement:
              - Sid: LeerSoloSusSecretos
                Effect: Allow
                Action: secretsmanager:GetSecretValue
                Resource:
                  - !Ref LoginSecret
                  - !Ref JwtSecret
              - Sid: TokenEcr
                Effect: Allow
                Action: ecr:GetAuthorizationToken
                Resource: '*'
              - Sid: DescargarImagenes
                Effect: Allow
                Action:
                  - ecr:BatchGetImage
                  - ecr:GetDownloadUrlForLayer
                  - ecr:BatchCheckLayerAvailability
                Resource: !Sub 'arn:aws:ecr:${AWS::Region}:${AWS::AccountId}:repository/${ProjectName}/*'
              - Sid: RespaldosSoloPrefijoBackups
                Effect: Allow
                Action:
                  - s3:PutObject
                  - s3:GetObject
                Resource: !Sub '${AppBucket.Arn}/backups/*'

  InstanceProfile:
    Type: AWS::IAM::InstanceProfile
    Condition: CreateOwnRole
    Properties:
      Roles: [!Ref InstanceRole]

  # ======================= SECRETOS (Secrets Manager) =======================
  # Sin "Name" a proposito: si el stack se borra y se recrea, un nombre fijo choca con la ventana de recuperacion.
  LoginSecret:
    Type: AWS::SecretsManager::Secret
    Metadata:
      checkov:
        skip:
          - id: CKV_AWS_149
            comment: "Se usa la clave administrada aws/secretsmanager; una CMK propia queda como mejora."
          - id: CKV2_AWS_57
            comment: "Rotacion automatica no implementada (requiere Lambda); riesgo residual documentado en Paso 6."
    Properties:
      Description: Credenciales de LogixPay-API (generadas por CloudFormation, nunca en el repositorio)
      GenerateSecretString:
        SecretStringTemplate: '{"username":"operador"}'
        GenerateStringKey: password
        PasswordLength: 24
        ExcludePunctuation: true

  JwtSecret:
    Type: AWS::SecretsManager::Secret
    Metadata:
      checkov:
        skip:
          - id: CKV_AWS_149
            comment: "Se usa la clave administrada aws/secretsmanager; una CMK propia queda como mejora."
          - id: CKV2_AWS_57
            comment: "Rotacion automatica no implementada; riesgo residual documentado en Paso 6."
    Properties:
      Description: Clave de firma JWT de LogixPay-API
      GenerateSecretString:
        SecretStringTemplate: '{}'
        GenerateStringKey: jwt_secret
        PasswordLength: 48
        ExcludePunctuation: true

  # ======================= S3 =======================
  AppBucket:
    Type: AWS::S3::Bucket
    DeletionPolicy: Delete
    Metadata:
      checkov:
        skip:
          - id: CKV_AWS_18
            comment: "Access logging del bucket de respaldos queda como mejora."
          - id: CKV_AWS_144
            comment: "Replicacion cross-region fuera del alcance (una sola region, riesgo residual)."
          - id: CKV_AWS_145
            comment: "Cifrado SSE-S3 (AES256); SSE-KMS con CMK queda como mejora."
          - id: CKV2_AWS_62
            comment: "Notificaciones de eventos no requeridas."
    Properties:
      VersioningConfiguration:
        Status: Enabled
      BucketEncryption:
        ServerSideEncryptionConfiguration:
          - ServerSideEncryptionByDefault:
              SSEAlgorithm: AES256
            BucketKeyEnabled: true
      PublicAccessBlockConfiguration:
        BlockPublicAcls: true
        BlockPublicPolicy: true
        IgnorePublicAcls: true
        RestrictPublicBuckets: true
      LifecycleConfiguration:
        Rules:
          - Id: limpiar-versiones-antiguas
            Status: Enabled
            NoncurrentVersionExpiration:
              NoncurrentDays: 90
            AbortIncompleteMultipartUpload:
              DaysAfterInitiation: 7
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-respaldos' }]

  AppBucketPolicy:
    Type: AWS::S3::BucketPolicy
    Properties:
      Bucket: !Ref AppBucket
      PolicyDocument:
        Version: '2012-10-17'
        Statement:
          - Sid: SoloTLS
            Effect: Deny
            Principal: '*'
            Action: 's3:*'
            Resource:
              - !GetAtt AppBucket.Arn
              - !Sub '${AppBucket.Arn}/*'
            Condition:
              Bool:
                'aws:SecureTransport': 'false'
          # Sesiones de instancias EC2 (userid "ROLEID:i-xxxx") no pueden administrar el bucket (evidencia Prueba 3)
          - Sid: InstanciasNoAdministranElBucket
            Effect: Deny
            Principal: '*'
            Action:
              - s3:DeleteBucket
              - s3:PutBucketPolicy
              - s3:DeleteBucketPolicy
              - s3:PutBucketVersioning
              - s3:PutEncryptionConfiguration
              - s3:PutBucketPublicAccessBlock
            Resource: !GetAtt AppBucket.Arn
            Condition:
              StringLike:
                'aws:userid': '*:i-*'

  LogsBucket:
    Type: AWS::S3::Bucket
    DeletionPolicy: Delete
    Metadata:
      checkov:
        skip:
          - id: CKV_AWS_18
            comment: "Bucket de logs: no se registra a si mismo."
          - id: CKV_AWS_144
            comment: "Replicacion cross-region fuera del alcance."
          - id: CKV_AWS_145
            comment: "Cifrado SSE-S3 requerido por los logs del ALB (no admiten SSE-KMS)."
          - id: CKV2_AWS_62
            comment: "Notificaciones de eventos no requeridas."
    Properties:
      VersioningConfiguration:
        Status: Enabled
      BucketEncryption:
        ServerSideEncryptionConfiguration:
          - ServerSideEncryptionByDefault:
              SSEAlgorithm: AES256
      PublicAccessBlockConfiguration:
        BlockPublicAcls: true
        BlockPublicPolicy: true
        IgnorePublicAcls: true
        RestrictPublicBuckets: true
      LifecycleConfiguration:
        Rules:
          - Id: expirar-logs
            Status: Enabled
            ExpirationInDays: 90
            NoncurrentVersionExpiration:
              NoncurrentDays: 30
            AbortIncompleteMultipartUpload:
              DaysAfterInitiation: 7
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-logs' }]

  LogsBucketPolicy:
    Type: AWS::S3::BucketPolicy
    Properties:
      Bucket: !Ref LogsBucket
      PolicyDocument:
        Version: '2012-10-17'
        Statement:
          - Sid: SoloTLS
            Effect: Deny
            Principal: '*'
            Action: 's3:*'
            Resource:
              - !GetAtt LogsBucket.Arn
              - !Sub '${LogsBucket.Arn}/*'
            Condition:
              Bool:
                'aws:SecureTransport': 'false'
          - Sid: CloudTrailAclCheck
            Effect: Allow
            Principal: { Service: cloudtrail.amazonaws.com }
            Action: s3:GetBucketAcl
            Resource: !GetAtt LogsBucket.Arn
            Condition:
              StringEquals:
                'aws:SourceArn': !Sub 'arn:aws:cloudtrail:${AWS::Region}:${AWS::AccountId}:trail/${ProjectName}-trail'
          - Sid: CloudTrailWrite
            Effect: Allow
            Principal: { Service: cloudtrail.amazonaws.com }
            Action: s3:PutObject
            Resource: !Sub '${LogsBucket.Arn}/AWSLogs/${AWS::AccountId}/*'
            Condition:
              StringEquals:
                's3:x-amz-acl': bucket-owner-full-control
                'aws:SourceArn': !Sub 'arn:aws:cloudtrail:${AWS::Region}:${AWS::AccountId}:trail/${ProjectName}-trail'
          # 127311923021 = cuenta del servicio ELB en us-east-1 (logs de acceso del ALB)
          - Sid: AlbAccessLogs
            Effect: Allow
            Principal: { AWS: 'arn:aws:iam::127311923021:root' }
            Action: s3:PutObject
            Resource: !Sub '${LogsBucket.Arn}/alb/AWSLogs/${AWS::AccountId}/*'

  # ======================= ALB =======================
  Alb:
    Type: AWS::ElasticLoadBalancingV2::LoadBalancer
    DependsOn: LogsBucketPolicy
    Metadata:
      checkov:
        skip:
          - id: CKV_AWS_150
            comment: "Proteccion contra eliminacion desactivada para poder limpiar el entorno del laboratorio."
    Properties:
      Type: application
      Scheme: internet-facing
      SecurityGroups: [!Ref AlbSG]
      Subnets: [!Ref PublicSubnetA, !Ref PublicSubnetB]
      LoadBalancerAttributes:
        - { Key: routing.http.drop_invalid_header_fields.enabled, Value: 'true' }
        - { Key: deletion_protection.enabled, Value: 'false' }
        - { Key: access_logs.s3.enabled, Value: 'true' }
        - { Key: access_logs.s3.bucket, Value: !Ref LogsBucket }
        - { Key: access_logs.s3.prefix, Value: alb }
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-alb' }]

  TgFront:
    Type: AWS::ElasticLoadBalancingV2::TargetGroup
    Properties:
      VpcId: !Ref Vpc
      Protocol: HTTP
      Port: 8080
      TargetType: instance
      HealthCheckProtocol: HTTP
      HealthCheckPath: /
      HealthCheckIntervalSeconds: 5
      HealthCheckTimeoutSeconds: 2
      HealthyThresholdCount: 2
      UnhealthyThresholdCount: 2
      Matcher: { HttpCode: '200' }
      TargetGroupAttributes:
        - { Key: deregistration_delay.timeout_seconds, Value: '30' }
      Targets:
        - { Id: !Ref AppInstanceA, Port: 8080 }
        - { Id: !Ref AppInstanceB, Port: 8080 }
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-tg-front' }]

  TgBack:
    Type: AWS::ElasticLoadBalancingV2::TargetGroup
    Properties:
      VpcId: !Ref Vpc
      Protocol: HTTP
      Port: 8000
      TargetType: instance
      HealthCheckProtocol: HTTP
      HealthCheckPath: /health
      HealthCheckIntervalSeconds: 5
      HealthCheckTimeoutSeconds: 2
      HealthyThresholdCount: 2
      UnhealthyThresholdCount: 2
      Matcher: { HttpCode: '200' }
      TargetGroupAttributes:
        - { Key: deregistration_delay.timeout_seconds, Value: '30' }
      Targets:
        - { Id: !Ref AppInstanceA, Port: 8000 }
        - { Id: !Ref AppInstanceB, Port: 8000 }
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-tg-back' }]

  Listener:
    Type: AWS::ElasticLoadBalancingV2::Listener
    Metadata:
      checkov:
        skip:
          - id: CKV_AWS_2
            comment: "HTTP sin certificado: AWS Academy no entrega dominio/ACM. HTTPS (ACM + redireccion) queda como mejora (Paso 6)."
          - id: CKV_AWS_103
            comment: "Aplica a listeners HTTPS; ver CKV_AWS_2."
    Properties:
      LoadBalancerArn: !Ref Alb
      Port: 80
      Protocol: HTTP
      DefaultActions:
        - Type: forward
          TargetGroupArn: !Ref TgFront

  RuleApi:
    Type: AWS::ElasticLoadBalancingV2::ListenerRule
    Properties:
      ListenerArn: !Ref Listener
      Priority: 10
      Conditions:
        - Field: path-pattern
          Values: ['/api/*']
      Actions:
        - Type: forward
          TargetGroupArn: !Ref TgBack

  RuleHealth:
    Type: AWS::ElasticLoadBalancingV2::ListenerRule
    Properties:
      ListenerArn: !Ref Listener
      Priority: 20
      Conditions:
        - Field: path-pattern
          Values: ['/health']
      Actions:
        - Type: forward
          TargetGroupArn: !Ref TgBack

  # ======================= COMPUTO (una instancia por AZ) =======================
  AppInstanceA:
    Type: AWS::EC2::Instance
    DependsOn: [AppDefaultRoute, AppIngressFront, AppIngressBack]
    Metadata:
      checkov:
        skip:
          - id: CKV_AWS_88
            comment: "IP publica solo para salida a Internet sin NAT; el ingreso queda restringido al SG del ALB."
    Properties:
      ImageId: !Ref LatestAmiId
      InstanceType: !Ref InstanceType
      IamInstanceProfile: !If [UseLab, !Ref LabInstanceProfileName, !Ref InstanceProfile]
      Monitoring: true
      EbsOptimized: true
      MetadataOptions:
        HttpTokens: required
        HttpEndpoint: enabled
        HttpPutResponseHopLimit: 2   # necesario para que los contenedores lleguen al metadata (IMDSv2)
      NetworkInterfaces:
        - DeviceIndex: '0'
          AssociatePublicIpAddress: true
          SubnetId: !Ref AppSubnetA
          GroupSet: [!Ref AppSG]
      BlockDeviceMappings:
        - DeviceName: /dev/xvda
          Ebs:
            VolumeSize: 20
            VolumeType: gp3
            Encrypted: true
            DeleteOnTermination: true
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-app-a' }]
      UserData:
        Fn::Base64: !Sub |
          #!/bin/bash
          set -eux
          exec > >(tee /var/log/finlogix-userdata.log) 2>&1
          dnf install -y docker
          systemctl enable --now docker
          # Script "per-boot": se ejecuta en cada arranque, descarga imagenes y levanta contenedores
          cat > /var/lib/cloud/scripts/per-boot/10-finlogix.sh <<'SCRIPT'
          #!/bin/bash
          set -eux
          systemctl start docker
          REGISTRY=${AWS::AccountId}.dkr.ecr.${AWS::Region}.amazonaws.com
          aws ecr get-login-password --region ${AWS::Region} | docker login --username AWS --password-stdin $REGISTRY
          docker pull ${BackendImage}
          docker pull ${FrontendImage}
          docker rm -f backend frontend || true
          docker run -d --name backend --restart unless-stopped \
            --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
            -p 8000:8000 \
            -e AWS_REGION=${AWS::Region} \
            -e LOGIN_SECRET_ARN=${LoginSecret} \
            -e JWT_SECRET_ARN=${JwtSecret} \
            ${BackendImage}
          docker run -d --name frontend --restart unless-stopped \
            --cap-drop ALL --security-opt no-new-privileges:true \
            -p 8080:8080 \
            ${FrontendImage}
          SCRIPT
          chmod +x /var/lib/cloud/scripts/per-boot/10-finlogix.sh
          /var/lib/cloud/scripts/per-boot/10-finlogix.sh

  AppInstanceB:
    Type: AWS::EC2::Instance
    DependsOn: [AppDefaultRoute, AppIngressFront, AppIngressBack]
    Metadata:
      checkov:
        skip:
          - id: CKV_AWS_88
            comment: "IP publica solo para salida a Internet sin NAT; el ingreso queda restringido al SG del ALB."
    Properties:
      ImageId: !Ref LatestAmiId
      InstanceType: !Ref InstanceType
      IamInstanceProfile: !If [UseLab, !Ref LabInstanceProfileName, !Ref InstanceProfile]
      Monitoring: true
      EbsOptimized: true
      MetadataOptions:
        HttpTokens: required
        HttpEndpoint: enabled
        HttpPutResponseHopLimit: 2
      NetworkInterfaces:
        - DeviceIndex: '0'
          AssociatePublicIpAddress: true
          SubnetId: !Ref AppSubnetB
          GroupSet: [!Ref AppSG]
      BlockDeviceMappings:
        - DeviceName: /dev/xvda
          Ebs:
            VolumeSize: 20
            VolumeType: gp3
            Encrypted: true
            DeleteOnTermination: true
      Tags: [{ Key: Name, Value: !Sub '${ProjectName}-app-b' }]
      UserData:
        Fn::Base64: !Sub |
          #!/bin/bash
          set -eux
          exec > >(tee /var/log/finlogix-userdata.log) 2>&1
          dnf install -y docker
          systemctl enable --now docker
          cat > /var/lib/cloud/scripts/per-boot/10-finlogix.sh <<'SCRIPT'
          #!/bin/bash
          set -eux
          systemctl start docker
          REGISTRY=${AWS::AccountId}.dkr.ecr.${AWS::Region}.amazonaws.com
          aws ecr get-login-password --region ${AWS::Region} | docker login --username AWS --password-stdin $REGISTRY
          docker pull ${BackendImage}
          docker pull ${FrontendImage}
          docker rm -f backend frontend || true
          docker run -d --name backend --restart unless-stopped \
            --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
            -p 8000:8000 \
            -e AWS_REGION=${AWS::Region} \
            -e LOGIN_SECRET_ARN=${LoginSecret} \
            -e JWT_SECRET_ARN=${JwtSecret} \
            ${BackendImage}
          docker run -d --name frontend --restart unless-stopped \
            --cap-drop ALL --security-opt no-new-privileges:true \
            -p 8080:8080 \
            ${FrontendImage}
          SCRIPT
          chmod +x /var/lib/cloud/scripts/per-boot/10-finlogix.sh
          /var/lib/cloud/scripts/per-boot/10-finlogix.sh

  # ======================= AUDITORIA =======================
  Trail:
    Type: AWS::CloudTrail::Trail
    Condition: DeployTrail
    DependsOn: LogsBucketPolicy
    Metadata:
      checkov:
        skip:
          - id: CKV_AWS_35
            comment: "Cifrado SSE-S3 del bucket de logs; SSE-KMS queda como mejora."
          - id: CKV_AWS_252
            comment: "Sin SNS en el laboratorio."
          - id: CKV2_AWS_10
            comment: "Integracion con CloudWatch Logs requiere rol IAM propio; mejora (Paso 6)."
    Properties:
      TrailName: !Sub '${ProjectName}-trail'
      S3BucketName: !Ref LogsBucket
      IsLogging: true
      IsMultiRegionTrail: true
      IncludeGlobalServiceEvents: true
      EnableLogFileValidation: true

Outputs:
  AlbDnsName:
    Description: DNS publico del ALB
    Value: !GetAtt Alb.DNSName
  TgFrontArn:
    Value: !Ref TgFront
  TgBackArn:
    Value: !Ref TgBack
  InstanceAId:
    Value: !Ref AppInstanceA
  InstanceBId:
    Value: !Ref AppInstanceB
  AppBucketName:
    Value: !Ref AppBucket
  LogsBucketName:
    Value: !Ref LogsBucket
  LoginSecretArn:
    Value: !Ref LoginSecret
  JwtSecretArn:
    Value: !Ref JwtSecret
  TrailName:
    Condition: DeployTrail
    Value: !Ref Trail
```

### 4.1 Qué hace cada bloque (para explicarlo en el informe)

| Bloque | Qué resuelve | Control NIST |
|---|---|---|
| VPC + 4 subredes en 2 AZ | Segmentación y base Multi-AZ | SC-7, CP-2 |
| `AlbSG` / `AppSG` + reglas separadas | Solo el ALB llega a los contenedores; sin SSH ni `0.0.0.0/0` hacia los nodos | AC-3, SC-7 |
| Instance profile (Lab o propio) | Identidad de la instancia sin llaves en disco | AC-6, IA-5 |
| Secrets Manager con `GenerateSecretString` | Credenciales generadas y nunca escritas en repo/Dockerfile | IA-5, SC-12 |
| `AppBucket` | Respaldos cifrados, versionados, sin acceso público | SC-28, CP-9, AC-3 |
| `LogsBucket` + `Trail` | Auditoría centralizada con validación de integridad | AU-2, AU-3, AU-9, AU-12 |
| ALB + 2 Target Groups + reglas | Balanceo y health checks | CP-2, SC-5 |
| EC2 (IMDSv2, EBS cifrado, contenedores hardened) | Cómputo endurecido | CM-6, SC-28, SI-7 |

### 4.2 Detalles importantes
- **No hay credenciales en la plantilla.** Las ARNs de los secretos se pasan a los contenedores; el valor lo lee el backend en tiempo de ejecución con el rol de la instancia.
- **`HttpPutResponseHopLimit: 2`**: sin esto, boto3 dentro del contenedor no alcanza el metadata de la instancia y no puede leer los secretos.
- **Script per-boot:** si cambias `BackendImage`/`FrontendImage` y actualizas el stack, CloudFormation reinicia las instancias y el script vuelve a descargar las imágenes. Limitación: se actualizan ambas a la vez (breve corte). Mejora futura: Auto Scaling con actualización progresiva.
- **Instancias y Target Groups:** se registran directamente por ID (el enunciado pide 2 nodos, uno por AZ).

---

## 5. Validación local de las plantillas

### 5.1 Comandos
```bash
pip install -U cfn-lint checkov
cfn-lint infra/template.yaml infra/ecr.yaml
checkov -d infra --framework cloudformation --compact
aws cloudformation validate-template --template-body file://infra/template.yaml
aws cloudformation validate-template --template-body file://infra/ecr.yaml
```

### 5.2 Hallazgos típicos de Checkov y cómo tratarlos
Los IDs pueden variar según la versión de Checkov. Ejecuta Checkov, lee la salida real y ajusta. Regla de oro: **corrige** lo corregible; **`skip` con comentario** solo lo que el laboratorio no permite. Cada skip es material para el Paso 6 (riesgos residuales).

| Hallazgo | Tratamiento |
|---|---|
| ALB sin HTTPS (CKV_AWS_2, 103) | Skip: sin dominio/ACM en Academy. Mejora: HTTPS + redirección + WAF |
| SG con puerto 80 abierto (CKV_AWS_260) | Skip: es el ALB público por diseño |
| EC2 con IP pública (CKV_AWS_88) | Skip: salida a Internet sin NAT |
| Secretos sin rotación / sin CMK (CKV2_AWS_57, CKV_AWS_149) | Skip: rotación manual → riesgo residual |
| S3 sin replicación / sin KMS / sin logging (CKV_AWS_144, 145, 18) | Skip: región única → riesgo residual |
| VPC sin Flow Logs (CKV2_AWS_11) | Skip: requiere rol IAM propio |
| Trail sin CloudWatch/KMS/SNS (CKV2_AWS_10, CKV_AWS_35, 252) | Skip |
| `CKV_AWS_24` (SSH abierto) | **No debe aparecer** en la plantilla buena; se provoca a propósito en la Prueba 1 |

Si `cfn-lint` se queja de `EmptyOnDelete` o propiedades nuevas, actualízalo (`pip install -U cfn-lint`).

---

## 6. Despliegue

### 6.1 Despliegue oficial = pipeline (Documento 2)
Para la evidencia final, el stack `finlogix-stack` debe quedar creado por el pipeline (un solo `CREATE_COMPLETE` limpio). Resumen de lo que hace:
1. Despliega `finlogix-ecr`.
2. Publica las imágenes en ECR con el hash del commit.
3. Despliega `finlogix-stack` con los parámetros `BackendImage`/`FrontendImage`.
4. Prueba `/health` vía el ALB.

### 6.2 Despliegue manual (solo para depurar; usa nombres distintos)
Necesita Docker instalado localmente. Usa `finlogix-test` para no ensuciar el stack oficial y bórralo antes de la corrida del pipeline.

```bash
export AWS_REGION=us-east-1
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
REGISTRY=$ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com
TAG=manual1

# 1) Repositorios
aws cloudformation deploy --template-file infra/ecr.yaml --stack-name finlogix-ecr-test \
  --parameter-overrides ProjectName=finlogix

# 2) Imágenes
aws ecr get-login-password | docker login --username AWS --password-stdin $REGISTRY
docker build -t $REGISTRY/finlogix/backend:$TAG  backend/
docker build -t $REGISTRY/finlogix/frontend:$TAG frontend/
docker push $REGISTRY/finlogix/backend:$TAG
docker push $REGISTRY/finlogix/frontend:$TAG

# 3) Plataforma
aws cloudformation deploy \
  --template-file infra/template.yaml \
  --stack-name finlogix-test \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides \
      BackendImage=$REGISTRY/finlogix/backend:$TAG \
      FrontendImage=$REGISTRY/finlogix/frontend:$TAG \
      UseLabInstanceProfile=true CreateTrail=true
```
> Dos stacks (`finlogix-ecr-test` y `finlogix-stack`) con el mismo `ProjectName` crearían repos ECR con el mismo nombre. Si ya probaste manualmente, **borra el stack de prueba y sus repos** antes de que el pipeline cree `finlogix-ecr`.
> Además, `CreateTrail=true` en dos stacks simultáneos falla (mismo nombre de trail). Borra el de prueba primero.

### 6.3 Seguir el despliegue
```bash
# Estado
aws cloudformation describe-stacks --stack-name finlogix-stack \
  --query "Stacks[0].StackStatus" --output text

# Eventos fallidos (si algo sale mal)
aws cloudformation describe-stack-events --stack-name finlogix-stack \
  --query "StackEvents[?contains(ResourceStatus,'FAILED')].[LogicalResourceId,ResourceStatusReason]" \
  --output table

# Outputs (DNS, buckets, IDs)
aws cloudformation describe-stacks --stack-name finlogix-stack \
  --query "Stacks[0].Outputs" --output table
```
Tiempos esperables: 5–10 minutos hasta `CREATE_COMPLETE` y 2–3 minutos más hasta que los Target Groups marquen `healthy`.

### 6.4 Variables de trabajo para las secciones siguientes
```bash
STACK=finlogix-stack
out() { aws cloudformation describe-stacks --stack-name $STACK \
  --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
ALB=$(out AlbDnsName); TGB=$(out TgBackArn); TGF=$(out TgFrontArn)
IA=$(out InstanceAId); IB=$(out InstanceBId)
APPB=$(out AppBucketName); LOGB=$(out LogsBucketName)
LOGIN_ARN=$(out LoginSecretArn)
echo $ALB
```

---

## 7. Verificación funcional (evidencia del Paso 4)

```bash
# Estado de los Target Groups (ambos deben estar healthy)
aws elbv2 describe-target-health --target-group-arn $TGF \
  --query "TargetHealthDescriptions[].[Target.Id,TargetHealth.State]" --output table
aws elbv2 describe-target-health --target-group-arn $TGB \
  --query "TargetHealthDescriptions[].[Target.Id,TargetHealth.State]" --output table

# Frontend
curl -i http://$ALB/

# Backend: health
curl -i http://$ALB/health

# Credenciales generadas (esta lectura queda en CloudTrail como GetSecretValue → sirve para la Prueba 4)
SECRET=$(aws secretsmanager get-secret-value --secret-id $LOGIN_ARN --query SecretString --output text)
USER=$(echo $SECRET | python3 -c "import sys,json;print(json.load(sys.stdin)['username'])")
PASS=$(echo $SECRET | python3 -c "import sys,json;print(json.load(sys.stdin)['password'])")

# Login → token
TOKEN=$(curl -s -X POST http://$ALB/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d "{\"username\":\"$USER\",\"password\":\"$PASS\"}" | python3 -c "import sys,json;print(json.load(sys.stdin)['access_token'])")

# Endpoint protegido
curl -i -H "Authorization: Bearer $TOKEN" http://$ALB/api/v1/liquidaciones
curl -i http://$ALB/api/v1/liquidaciones     # sin token: debe responder 401
```

**Capturas (no muestres la contraseña ni el token completos; difumínalos):**
1. Consola CloudFormation → stack `CREATE_COMPLETE` (pestañas *Events*, *Resources*, *Outputs*).
2. Target Groups con 2 targets `healthy`.
3. Salidas de `curl` para `/`, `/health` y `/api/v1/liquidaciones` (con y sin token).
4. Navegador abierto en `http://<DNS-ALB>/` con el portal.

---

## 8. Prueba 2 – Alta disponibilidad (failover Multi-AZ)

Abre dos terminales.

**Terminal 1 – tráfico continuo (guarda el log como evidencia):**
```bash
while true; do
  printf "%s " "$(date +%T)"
  curl -s -o /dev/null -m 3 -w "front=%{http_code} " http://$ALB/
  curl -s -o /dev/null -m 3 -w "health=%{http_code}\n" http://$ALB/health
  sleep 1
done | tee prueba2.log
```

**Terminal 2 – secuencia:**
```bash
# 0) Estado inicial
aws elbv2 describe-target-health --target-group-arn $TGB --query "TargetHealthDescriptions[].[Target.Id,TargetHealth.State]" --output table

# 1) Detener una instancia (anota la hora exacta)
date +%T; aws ec2 stop-instances --instance-ids $IA

# 2) Mientras tanto, observa los targets (repite cada ~10 s)
aws elbv2 describe-target-health --target-group-arn $TGB --query "TargetHealthDescriptions[].[Target.Id,TargetHealth.State]" --output table

# 3) Después de 1-2 minutos, vuelve a iniciar la instancia
aws ec2 start-instances --instance-ids $IA
```

**Qué esperar y cómo reportarlo con honestidad:**
- Con health checks cada 5 s y 2 fallas para marcar *unhealthy*, el ALB tarda ≈10–15 s en dejar de enviar tráfico a la instancia detenida. En ese intervalo puede aparecer algún `502/504` o timeouts en el log.
- Después, todo vuelve a `200` atendido por la otra AZ. Ese tiempo medido es tu **RTO observado** (úsalo en el Paso 6).
- Al reiniciar la instancia, el script per-boot vuelve a levantar los contenedores y el target regresa a `healthy` (tarda 1–3 minutos; la IP pública cambia, no importa porque el acceso es por ALB).
- Repite deteniendo `$IB` si quieres demostrar simetría.

**Capturas:** (a) ambos targets healthy, (b) log con la transición, (c) un target `unhealthy/unused` y el otro `healthy`, (d) `200` sostenido, (e) recuperación.

---

## 9. Prueba 3 – Control de acceso y segmentación

### 9.1 Acceso directo a los nodos (sin pasar por el ALB)
```bash
IPA=$(aws ec2 describe-instances --instance-ids $IA \
  --query "Reservations[0].Instances[0].PublicIpAddress" --output text)
echo $IPA

curl -m 5 -v http://$IPA:8080/        # esperado: timeout (SG lo bloquea)
curl -m 5 -v http://$IPA:8000/health  # esperado: timeout
curl -m 5 -v http://$IPA:22/          # esperado: timeout
# Opcional si tienes nmap:
nmap -Pn -p 22,80,8000,8080 $IPA      # esperado: filtered
```
Compara con el acceso por ALB (funciona). Captura además las reglas de `AppSG` (EC2 → Security Groups) mostrando que el único origen permitido es `AlbSG`.

### 9.2 Acciones no autorizadas desde la propia instancia
No hay SSH abierto: entra con **Session Manager**.
- Consola: EC2 → Instances → selecciona la instancia → **Connect** → pestaña **Session Manager**.
- O por CLI (necesita el plugin `session-manager-plugin`): `aws ssm start-session --target $IA`.

Si Session Manager no aparece habilitado, espera 2–3 minutos tras el arranque (el agente debe registrarse) y confirma `aws ssm describe-instance-information`.

Dentro de la sesión:
```bash
sudo -i
export AWS_DEFAULT_REGION=us-east-1
aws sts get-caller-identity                     # muestra el rol de la instancia

# Reemplaza <APPBUCKET> por el valor de $APPB (impreso antes)
B=<APPBUCKET>

aws s3api delete-bucket --bucket $B                              # esperado: AccessDenied (Deny explícito)
aws s3api put-bucket-policy --bucket $B --policy '{}'            # esperado: AccessDenied
aws s3api put-bucket-versioning --bucket $B \
  --versioning-configuration Status=Suspended                    # esperado: AccessDenied
aws iam create-user --user-name intruso                          # esperado: AccessDenied
aws iam attach-role-policy --role-name LabRole \
  --policy-arn arn:aws:iam::aws:policy/AdministratorAccess       # esperado: AccessDenied

# Control positivo (lo que SÍ debe poder hacer)
echo test > /tmp/t.txt
aws s3 cp /tmp/t.txt s3://$B/backups/t.txt                       # permitido
aws secretsmanager get-secret-value --secret-id <LOGIN_ARN>      # permitido (solo sus secretos)
```
Interpretación para el informe:
- Con **rol propio** (`UseLabInstanceProfile=false`): el `AccessDenied` viene de la política IAM de mínimo privilegio (no hay permisos concedidos más allá de secretos, ECR y `backups/*`).
- Con **LabRole**: el rol es amplio, así que la denegación de S3 la produce el **`Deny` explícito de la bucket policy** para sesiones de instancia, y las de IAM las produce el propio entorno del lab. Dilo con claridad: es una limitación del laboratorio, y en producción se usaría un rol propio (mostrar la política de la plantilla como diseño).

**Capturas:** cada comando y su salida (AccessDenied), el control positivo, y las reglas del SG. Mapeo: AC-3, AC-6, SC-7.

---

## 10. Prueba 4 – Auditoría y trazabilidad (CloudTrail)

Espera 5–15 minutos después de ejecutar las acciones (los eventos tardan en aparecer).

```bash
# Despliegue del stack (aws cloudformation deploy genera ChangeSets)
aws cloudtrail lookup-events --region us-east-1 \
  --lookup-attributes AttributeKey=EventName,AttributeValue=CreateChangeSet \
  --max-results 5 --query "Events[].[EventTime,EventName,Username]" --output table
aws cloudtrail lookup-events --region us-east-1 \
  --lookup-attributes AttributeKey=EventName,AttributeValue=ExecuteChangeSet \
  --max-results 5 --query "Events[].[EventTime,EventName,Username]" --output table

# Acceso a secretos (del backend al arrancar y tuyo de la sección 7)
aws cloudtrail lookup-events --region us-east-1 \
  --lookup-attributes AttributeKey=EventName,AttributeValue=GetSecretValue \
  --max-results 10 --query "Events[].[EventTime,EventName,Username]" --output table

# Cambios de estado de instancias (Prueba 2)
aws cloudtrail lookup-events --region us-east-1 \
  --lookup-attributes AttributeKey=EventName,AttributeValue=StopInstances --max-results 5
aws cloudtrail lookup-events --region us-east-1 \
  --lookup-attributes AttributeKey=EventName,AttributeValue=StartInstances --max-results 5

# Intentos denegados de la Prueba 3 (buscar errorCode AccessDenied dentro del JSON)
aws cloudtrail lookup-events --region us-east-1 \
  --lookup-attributes AttributeKey=EventName,AttributeValue=DeleteBucket --max-results 5

# Logs entregados al bucket y validación de integridad
aws s3 ls s3://$LOGB/AWSLogs/ --recursive | tail -5
TRAIL_ARN=$(aws cloudtrail describe-trails --trail-name-list finlogix-trail --query "trailList[0].TrailARN" --output text)
aws cloudtrail get-trail-status --name $TRAIL_ARN
aws cloudtrail validate-logs --trail-arn $TRAIL_ARN --start-time $(date -u -d '-2 hours' +%Y-%m-%dT%H:%M:%SZ)
```
(En macOS el `date -d` cambia a `date -u -v-2H +...`.)

Si no puedes crear trail (`CreateTrail=false`): usa la consola **CloudTrail → Event history** (muestra los mismos eventos de gestión de los últimos 90 días) y explica la limitación.

**Qué mostrar en cada evento:** hora, `eventName`, `userIdentity` (quién), `sourceIPAddress` (desde dónde), y `errorCode` en las acciones denegadas. Ese es el vínculo con AU-2, AU-3, AU-12 y AU-9 (validación de integridad).

---

## 11. Evidencias AWS: lista de capturas

| # | Captura | Paso del informe |
|---|---|---|
| 1 | Stack `CREATE_COMPLETE` + Resources + Outputs | 4 |
| 2 | VPC con 4 subredes en 2 AZ | 4 |
| 3 | SGs: `AlbSG` y `AppSG` (origen solo `AlbSG`) | 4, 5 |
| 4 | ALB, listener y reglas `/api/*` y `/health` | 4 |
| 5 | Target Groups healthy | 4, 5 |
| 6 | Instance profile / rol usado | 3, 4 |
| 7 | Secrets Manager (2 secretos, sin mostrar valores) | 3, 4 |
| 8 | S3 `AppBucket`: cifrado, versionado, Block Public Access | 3, 4 |
| 9 | CloudTrail activo (trail, logging ON, validación de logs) | 3, 4 |
| 10 | `curl` a `/`, `/health`, `/api/v1/liquidaciones` | 4 |
| 11 | Prueba 2 completa | 5 |
| 12 | Prueba 3 completa | 5 |
| 13 | Prueba 4 completa | 5 |

---

## 12. Costos y limpieza

**Qué consume créditos mientras esté desplegado (aprox., verifica en el panel del lab):** ALB (~0,5–0,6 USD/día), 2 × t3.small (~1 USD/día), IPv4 públicas y almacenamiento. Un par de días de trabajo es manejable; evita dejar el stack semanas.

**Tomadas todas las capturas, limpia así:**

```bash
pip install boto3     # solo para vaciar buckets versionados

python3 - <<EOF
import boto3
s3 = boto3.resource("s3")
for b in ["$APPB", "$LOGB"]:
    s3.Bucket(b).object_versions.delete()
    print("vaciado", b)
EOF

aws cloudformation delete-stack --stack-name finlogix-stack
aws cloudformation wait stack-delete-complete --stack-name finlogix-stack

aws cloudformation delete-stack --stack-name finlogix-ecr
aws cloudformation wait stack-delete-complete --stack-name finlogix-ecr
```
- Si el borrado falla en `LogsBucket` (CloudTrail alcanzó a escribir otro log), vuelve a vaciarlo y repite `delete-stack`.
- Revisa que no queden ALB, instancias ni Elastic IPs (consola EC2). Los secretos eliminados quedan en periodo de recuperación; no molesta porque la plantilla no usa nombre fijo.
- Si necesitas **repetir** el despliegue limpio (p. ej. para una captura mejor), borra ambos stacks y vuelve a ejecutar el pipeline.

---

## 13. Problemas frecuentes

| Síntoma | Causa probable | Qué hacer |
|---|---|---|
| `ExpiredToken` / `InvalidClientTokenId` | Sesión del lab vencida | Reiniciar lab, actualizar credenciales locales y secrets de GitHub |
| Stack en `ROLLBACK_COMPLETE` | Un recurso falló | Ver eventos fallidos (6.3); borrar el stack antes de reintentar |
| `AccessDenied` creando `AWS::IAM::Role` | Academy no permite roles | `UseLabInstanceProfile=true` |
| `Access Denied for bucket` al crear el ALB | Falta la política de logs ALB o `DependsOn` | Revisar `AlbAccessLogs` y que el ALB dependa de `LogsBucketPolicy` |
| `Insufficient S3 bucket policy` al crear el trail | Condiciones de la política | Revisar `CloudTrailAclCheck/Write` y que el nombre del trail coincida con la ARN de la política |
| Error creando CloudTrail por permisos | Academy limita CloudTrail | `CreateTrail=false` + Event History |
| Targets `unhealthy` | Contenedores no arrancaron | Session Manager → `sudo tail -100 /var/log/finlogix-userdata.log` y `sudo docker ps -a`, `sudo docker logs backend` |
| `docker pull` falla en la instancia | Imagen/tag inexistente o sin permiso ECR | Verificar tag en ECR y permisos del rol |
| Backend se reinicia en bucle | No puede leer secretos | Verificar `HttpPutResponseHopLimit: 2`, ARNs en `docker inspect backend`, permiso `GetSecretValue` |
| ALB responde 503 | Sin targets healthy | Ver Target Groups; esperar 2–3 min tras el arranque |
| ALB responde 502 en `/api` | Backend caído o puerto equivocado | Ver `docker logs backend`; el backend debe escuchar en `0.0.0.0:8000` |
| Pull de imagen `IMMUTABLE` rechazado al subir | Tag ya existe | Usar un tag nuevo (el pipeline ya lo omite si existe) |
| `/health` responde pero login da 500 | Secreto con otro formato | Debe ser `{"username","password"}` y `{"jwt_secret"}` |
| Session Manager no conecta | Agente no registrado o sin salida 443 | Esperar y revisar `describe-instance-information`; verificar egress 443 en `AppSG` |
