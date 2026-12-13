const $ = (id) => document.getElementById(id);
let token = null;

async function checkHealth() {
  try {
    const r = await fetch("/health");
    $("health").textContent = r.ok ? "operativo" : "con problemas";
  } catch { $("health").textContent = "sin conexión"; }
}

async function login() {
  $("msg").textContent = "";
  const r = await fetch("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: $("user").value, password: $("pass").value }),
  });
  if (!r.ok) { $("msg").textContent = "Credenciales inválidas"; return; }
  token = (await r.json()).access_token;
  $("pass").value = "";
  await loadData();
}

async function loadData() {
  const r = await fetch("/api/v1/liquidaciones", { headers: { Authorization: "Bearer " + token } });
  if (!r.ok) { $("msg").textContent = "Sesión expirada"; return; }
  const { items } = await r.json();
  const tbody = $("rows");
  tbody.replaceChildren();
  for (const it of items) {
    const tr = document.createElement("tr");
    for (const v of [it.id, it.guia_despacho, it.transportista, it.monto_clp.toLocaleString("es-CL"), it.estado]) {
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
checkHealth();
