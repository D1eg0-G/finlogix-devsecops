const $ = (id) => document.getElementById(id);
let token = null;

async function checkHealth() {
  try {
    const r = await fetch("/health");

    $("health").textContent = r.ok ? "Operativo" : "Con problemas";

    $("health").className = r.ok ? "status-online" : "status-offline";
  } catch {
    $("health").textContent = "Sin conexión";
    $("health").className = "status-offline";
  }
}

async function login() {
  const button = $("btn-login");
  const username = $("user").value.trim();
  const password = $("pass").value;

  if (button.disabled) return;

  $("msg").textContent = "";

  if (!username || !password) {
    $("msg").textContent = "Completa todos los campos.";
    return;
  }

  button.disabled = true;
  button.textContent = "Iniciando sesión...";

  try {
    const r = await fetch("/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        username,
        password,
      }),
    });

    if (!r.ok) {
      $("msg").textContent =
        r.status === 401
          ? "Usuario o contraseña incorrectos."
          : "No fue posible iniciar sesión.";
      return;
    }

    token = (await r.json()).access_token;
    $("pass").value = "";

    await loadData();
  } catch {
    $("msg").textContent = "No se pudo conectar con el servicio.";
  } finally {
    button.disabled = false;
    button.textContent = "Iniciar sesión";
  }
}

async function loadData() {
  const r = await fetch("/api/v1/liquidaciones", {
    headers: {
      Authorization: "Bearer " + token,
    },
  });

  if (!r.ok) {
    token = null;

    $("msg").textContent =
      r.status === 401
        ? "Sesión expirada."
        : "No se pudieron cargar las liquidaciones.";

    return;
  }

  const { items } = await r.json();
  const tbody = $("rows");

  tbody.replaceChildren();

  for (const it of items) {
    const tr = document.createElement("tr");

    for (const v of [
      it.id,
      it.guia_despacho,
      it.transportista,
      it.monto_clp.toLocaleString("es-CL"),
      it.estado,
    ]) {
      const td = document.createElement("td");
      td.textContent = v;
      tr.appendChild(td);
    }

    tbody.appendChild(tr);
  }

  $("login").hidden = true;
  $("data").hidden = false;
}

$("btn-login").addEventListener("click", login);

for (const id of ["user", "pass"]) {
  $(id).addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      login();
    }
  });
}

checkHealth();
