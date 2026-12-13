import hmac
import json
import os
import time
from contextlib import asynccontextmanager

import boto3
import jwt
from fastapi import Depends, FastAPI, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel

REGION = os.getenv("AWS_REGION", "us-east-1")
TOKEN_TTL_SECONDS = 15 * 60
state = {"user": None, "password": None, "jwt_key": None}


def load_secrets() -> None:
    """Lee credenciales desde Secrets Manager con el rol de la instancia.
    Para pruebas locales (sin AWS) se pueden pasar LOCAL_USER, LOCAL_PASS, LOCAL_JWT por entorno."""
    if os.getenv("LOCAL_JWT"):
        state.update(user=os.environ["LOCAL_USER"], password=os.environ["LOCAL_PASS"],
                     jwt_key=os.environ["LOCAL_JWT"])
        return
    sm = boto3.client("secretsmanager", region_name=REGION)
    login = json.loads(sm.get_secret_value(SecretId=os.environ["LOGIN_SECRET_ARN"])["SecretString"])
    key = json.loads(sm.get_secret_value(SecretId=os.environ["JWT_SECRET_ARN"])["SecretString"])
    state.update(user=login["username"], password=login["password"], jwt_key=key["jwt_secret"])


@asynccontextmanager
async def lifespan(app: FastAPI):
    load_secrets()   # si falla, el contenedor termina y Docker lo reinicia
    yield


app = FastAPI(title="LogixPay-API", lifespan=lifespan,
              docs_url=None, redoc_url=None, openapi_url=None)
bearer = HTTPBearer(auto_error=False)


class LoginIn(BaseModel):
    username: str
    password: str


def require_token(cred: HTTPAuthorizationCredentials = Depends(bearer)) -> dict:
    if cred is None:
        raise HTTPException(status_code=401, detail="Falta token")
    try:
        return jwt.decode(cred.credentials, state["jwt_key"], algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Token invalido o expirado")


@app.get("/health")
def health():
    return {"status": "ok", "secrets_loaded": state["jwt_key"] is not None}


@app.post("/api/v1/auth/login")
def login(body: LoginIn):
    ok_user = hmac.compare_digest(body.username, state["user"])
    ok_pass = hmac.compare_digest(body.password, state["password"])
    if not (ok_user and ok_pass):
        raise HTTPException(status_code=401, detail="Credenciales invalidas")
    now = int(time.time())
    token = jwt.encode({"sub": body.username, "iat": now, "exp": now + TOKEN_TTL_SECONDS},
                       state["jwt_key"], algorithm="HS256")
    return {"access_token": token, "token_type": "bearer", "expires_in": TOKEN_TTL_SECONDS}


@app.get("/api/v1/liquidaciones")
def liquidaciones(_: dict = Depends(require_token)):
    # Datos de ejemplo (sinteticos). Aqui se conectaria la logica real de liquidaciones.
    return {"items": [
        {"id": "LQ-0001", "guia_despacho": "GD-45012", "transportista": "Transportes del Sur", "monto_clp": 1250000, "estado": "AUTORIZADA"},
        {"id": "LQ-0002", "guia_despacho": "GD-45013", "transportista": "Cargas Araucania", "monto_clp": 890000, "estado": "PENDIENTE"},
        {"id": "LQ-0003", "guia_despacho": "GD-45019", "transportista": "Logistica Austral", "monto_clp": 2140000, "estado": "AUTORIZADA"},
    ]}
