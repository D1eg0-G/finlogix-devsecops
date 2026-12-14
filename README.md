# FinLogix Austral SpA – Plataforma DevSecOps en AWS

Proyecto ABP (TI3062 – Unidad 4): LogixPortal (frontend) + LogixPay-API (backend) en contenedores,
desplegados Multi-AZ en AWS con CloudFormation y un pipeline de GitHub Actions con 3 Security Gates.

## Estructura
- `infra/ecr.yaml` – repositorios ECR (stack `finlogix-ecr`)
- `infra/template.yaml` – VPC, ALB, 2 EC2, Secrets Manager, S3, CloudTrail (stack `finlogix-stack`)
- `backend/` – API FastAPI (no-root)
- `frontend/` – portal estático en Nginx no-root
- `.github/workflows/devsecops.yml` – Gitleaks · cfn-lint + Checkov · Trivy · despliegue

## Pipeline
1. Gate 1 – Gitleaks (secretos)
2. Gate 2 – cfn-lint + Checkov (CloudFormation)
3. Gate 3 – Trivy (imágenes, CRITICAL)
4. Despliegue a AWS solo desde `main` y solo si los 3 gates pasan

## Configuración requerida (Settings → Secrets and variables → Actions)
Secrets: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` (cambian en cada sesión del lab)
Variables: `USE_LAB_PROFILE=true`, `CREATE_TRAIL=true`

No hay credenciales en el repositorio: los secretos de la aplicación se generan en AWS Secrets Manager.

## Consideraciones de seguridad

Este proyecto corresponde a una implementación académica.
- Los datos de liquidaciones son sintéticos.
- Las credenciales de la aplicación se gestionan mediante AWS Secrets Manager.
- El despliegue utiliza credenciales temporales de AWS Academy.
- La variable `DEPLOY_ENABLED` permite habilitar o deshabilitar el despliegue automático.
- El despliegue permanece deshabilitado por defecto.
- La implementación utiliza HTTP y no está destinada a entornos productivos.
- Las restricciones de AWS Academy y las excepciones de seguridad se documentan en el informe técnico.
