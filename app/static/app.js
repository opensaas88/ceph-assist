"use strict";
/* ============ outils ============ */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $("#view");
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtBytes = (b) => {
  const u = ["o", "Ko", "Mo", "Go", "To", "Po"]; let i = 0; b = Number(b) || 0;
  while (b >= 1000 && i < u.length - 1) { b /= 1000; i++; }
  return `${b.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} ${u[i]}`;
};
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
const typeLabel = (t) => (t && t !== "UNKNOWN" ? t : "inconnu");
let poll = null;

async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).detail || msg; } catch {}
    throw new Error(msg);
  }
  return r.json();
}
const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body ?? {}) });
const fail = (err) => { view.innerHTML = `<div class="errbox"><strong>Impossible de charger les données.</strong><br>${esc(err.message)}</div>`; };
const dotFor = (sev) => ({ crit: "err", warn: "warn", info: "off", ok: "ok" }[sev] || "off");

/* ============ fenêtre de confirmation des actions ============ */
async function openAction(name, params) {
  const dlg = $("#dlg");
  dlg.innerHTML = `<div class="dlg"><div class="sub">Préparation du plan…</div></div>`;
  dlg.showModal();
  let p;
  try { p = await post(`/api/actions/${name}/preview`, { params }); }
  catch (e) {
    dlg.innerHTML = `<div class="dlg"><h2 id="dlg-title">Action impossible</h2><div class="errbox">${esc(e.message)}</div>
      <div style="display:flex;justify-content:flex-end"><button class="btn plain" id="dx">Fermer</button></div></div>`;
    $("#dx").onclick = () => dlg.close(); return;
  }
  dlg.innerHTML = `<div class="dlg">
    <div class="row" style="align-items:center"><h2 id="dlg-title">${esc(p.title)}</h2><span class="chip danger-${esc(p.danger)}">Risque ${esc(p.danger)}</span></div>
    ${p.simulated ? `<div class="warnbox">Mode démo : l'exécution est simulée, rien n'est envoyé à un cluster.</div>` : ""}
    ${p.warnings.map((w) => `<div class="warnbox">${esc(w)}</div>`).join("")}
    <div class="lbl">Ce qui va être fait (${p.steps.length} étape${p.steps.length > 1 ? "s" : ""})</div>
    <ol class="steplist">${p.steps.map((s, i) => `<li><strong>${i + 1}. ${esc(s.title)}</strong><code>${esc(s.cmd)}</code></li>`).join("")}</ol>
    ${p.notes.map((n) => `<div class="sub" style="font-size:13px">${esc(n)}</div>`).join("")}
    ${p.confirm ? `<label class="f">Pour confirmer, tape <span class="mono" style="color:var(--orange-t)">${esc(p.confirm)}</span><input class="in mono" id="dconf" autocomplete="off"></label>` : ""}
    ${p.can_run ? "" : `<div class="errbox">${esc(p.why)}${/écriture/.test(p.why) ? ` <a href="#/clusters" id="dgo">Ouvrir Clusters</a>` : ""}</div>`}
    <div id="derr"></div>
    <div style="display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap">
      <button class="btn plain" id="dx">Annuler</button>
      <button class="btnp" id="drun" ${p.can_run ? "" : "disabled"}>${p.simulated ? "Simuler" : "Exécuter"}</button>
    </div></div>`;
  $("#dx").onclick = () => dlg.close();
  const go = $("#dgo"); if (go) go.onclick = () => dlg.close();
  const run = $("#drun"), conf = $("#dconf");
  if (conf) { run.disabled = true; conf.oninput = () => (run.disabled = !p.can_run || conf.value.trim() !== p.confirm); conf.focus(); }
  run.onclick = async () => {
    run.disabled = true;
    try {
      const job = await post(`/api/actions/${name}/run`, { params, confirm: conf ? conf.value : "" });
      dlg.close(); await refreshHeader(); location.hash = `#/taches/${job.id}`;
    } catch (e) { $("#derr").innerHTML = `<div class="errbox">${esc(e.message)}</div>`; run.disabled = false; }
  };
}

/* ============ Vue d'ensemble ============ */
function setHealth(o) {
  const d = $("#cluster-dot"), n = (o.checks || []).length;
  d.className = "dot " + (o.ceph_installed === false ? "off" : o.health === "HEALTH_OK" ? "ok" : o.health === "HEALTH_ERR" ? "err" : "warn");
  const bd = $("#diag-badge"); bd.hidden = !n; bd.textContent = n;
}
async function dashboard() {
  const [o, adv] = await Promise.all([api("/api/overview"), api("/api/advisor").catch(() => [])]);
  setHealth(o);
  const used = pct(o.bytes_used, o.bytes_total);
  const sev = o.ceph_installed === false ? "off" : o.health === "HEALTH_OK" ? "ok" : o.health === "HEALTH_ERR" ? "err" : "warn";
  const todo = [
    ...o.checks.map((c) => ({ tag: c.severity === "HEALTH_ERR" ? "Critique" : "Alerte", cls: c.severity === "HEALTH_ERR" ? "chipw" : "chipo", title: c.code.replace(/_/g, " "), detail: c.message, href: "#/diagnostic", label: "Comprendre" })),
    ...adv.filter((f) => f.sev !== "ok").map((f) => ({ tag: { crit: "Critique", warn: "À vérifier", info: "Conseil" }[f.sev], cls: f.sev === "crit" ? "chipw" : f.sev === "warn" ? "chipo" : "", title: f.title, detail: f.detail, action: f.action })),
  ];
  window._todo = todo;
  view.innerHTML = `
  <div class="row"><div><div class="sub" style="font-size:13px">Cluster ${esc(window.INFO.cluster)} · ${esc(o.version || "")}</div><h1>Vue d'ensemble</h1></div>
    <div style="display:flex;gap:8px"><button class="btn" id="refresh">Actualiser</button><button class="btnp" id="newact">Nouvelle action</button></div></div>
  ${o.ceph_installed === false ? `<section class="card alert"><div class="stat"><span class="dot off"></span><div><strong>Ceph n'est pas encore installé</strong><span>Le déploiement guidé vérifie les réseaux puis crée moniteurs et managers.</span></div></div><a class="btn" href="#/deploiement">Préparer le déploiement</a></section>`
  : sev === "ok" ? `<section class="okbox" style="display:flex;gap:12px;align-items:center"><span class="dot ok"></span><strong>HEALTH_OK</strong> · toutes les PG sont active+clean, ${o.osd_up}/${o.osd_total} OSD up.</section>`
  : `<section class="${sev === "err" ? "errbox" : "warnbox"}" style="display:flex;flex-wrap:wrap;gap:12px 16px;align-items:center">
      <div style="flex:1 1 320px"><strong>${esc(o.health)} · ${esc(o.checks[0]?.message || "")}</strong>
      <div style="opacity:.85">${o.pg_total - o.pg_clean ? `${o.pg_total - o.pg_clean} PG sur ${o.pg_total} pas encore active+clean.` : "Toutes les PG sont active+clean : les données sont intactes."}${o.checks.length > 1 ? ` ${o.checks.length - 1} autre(s) alerte(s).` : ""}</div></div>
      <a class="btn" href="#/diagnostic">Comprendre et corriger</a></section>`}
  <section class="grid">
    <div class="tile"><div style="display:flex;justify-content:space-between"><span>Capacité utilisée</span><span>${fmtBytes(o.bytes_total)} bruts</span></div><b>${used} %</b><div class="bar"><i style="width:${used}%"></i></div></div>
    <div class="tile"><div style="display:flex;justify-content:space-between"><span>OSD</span>${o.osd_up < o.osd_total ? `<span class="amber" style="font-weight:600">${o.osd_total - o.osd_up} down</span>` : ""}</div><b>${o.osd_up}<span style="font-size:15px;color:var(--muted);font-weight:500"> / ${o.osd_total} up</span></b>
      <div style="display:flex;gap:3px;margin-top:10px" aria-hidden="true">${Array.from({ length: Math.min(o.osd_total, 48) }, (_, i) => `<span style="flex:1;height:6px;border-radius:3px;background:${i < o.osd_up ? "var(--green)" : "var(--red)"}"></span>`).join("")}</div></div>
    <div class="tile"><span>Placement groups</span><b>${o.pg_clean}<span style="font-size:15px;color:var(--muted);font-weight:500"> / ${o.pg_total} clean</span></b><div class="bar"><i style="width:${pct(o.pg_clean, o.pg_total)}%;background:var(--green)"></i></div></div>
    <div class="tile"><span>I/O client</span><b>${fmtBytes(o.read_bps)}/s</b><span>lecture · ${fmtBytes(o.write_bps)}/s écriture</span></div>
  </section>
  <section style="display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start">
    <div class="card" style="flex:3 1 440px;min-width:0;padding:0;overflow:hidden">
      <div class="row" style="align-items:center;padding:14px 18px;border-bottom:1px solid var(--line2)"><h2>À traiter</h2><span class="sub" style="font-size:13px">${todo.length} élément${todo.length > 1 ? "s" : ""}</span></div>
      ${todo.length ? todo.slice(0, 8).map((t, i) => `<div style="display:flex;align-items:center;gap:14px;padding:13px 18px;border-bottom:1px solid var(--line2)">
        <span class="chip ${t.cls}" style="flex:none">${esc(t.tag)}</span>
        <div style="flex:1;min-width:0"><div style="font-weight:600;color:var(--strong)">${esc(t.title)}</div><div class="sub" style="font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(t.detail)}">${esc(t.detail)}</div></div>
        ${t.action ? `<button class="btn mini" data-todo="${i}">${esc(t.action.label)}</button>` : `<a class="btn mini" href="${esc(t.href || "#/diagnostic")}">${esc(t.label || "Voir")}</a>`}</div>`).join("")
        : `<div class="empty">Rien à signaler.</div>`}
      ${todo.length > 8 ? `<div style="padding:12px 18px"><a href="#/diagnostic">Voir les ${todo.length} éléments</a></div>` : ""}
    </div>
    <div class="card" style="flex:2 1 300px;min-width:0;padding:0;overflow:hidden">
      <div class="row" style="align-items:center;padding:14px 18px;border-bottom:1px solid var(--line2)"><h2>Nœuds</h2><a href="#/crush" style="font-size:13px">Voir la CRUSH map</a></div>
      ${o.nodes.map((n) => `<div style="display:flex;align-items:center;gap:12px;padding:12px 18px;border-bottom:1px solid var(--line2)"><span class="dot ${n.online ? "ok" : "err"}"></span>
        <div style="flex:1"><div style="font-weight:600;color:var(--strong)">${esc(n.name)}</div><div class="sub" style="font-size:12px">${esc(n.detail || (n.online ? "En ligne" : "Hors ligne"))}</div></div></div>`).join("")}
    </div>
  </section>
  <div class="sub" style="font-size:12px" id="ts"></div>`;
  $("#ts").textContent = "Mis à jour à " + new Date().toLocaleTimeString("fr-FR");
  $("#refresh").onclick = () => route();
  $("#newact").onclick = () => openPalette();
  $$("[data-todo]").forEach((b) => (b.onclick = () => { const t = todo[+b.dataset.todo]; openAction(t.action.name, t.action.params); }));
}

/* ============ Déploiement ============ */
async function deploy(pubv, cluv) {
  const q = pubv !== undefined ? `?${new URLSearchParams({ public: pubv, cluster: cluv })}` : "";
  const [d, o] = await Promise.all([api("/api/deploy/network" + q), api("/api/overview")]);
  const installed = o.ceph_installed !== false;
  view.innerHTML = `
  <div><h1>Déployer Ceph</h1><div class="sub">Chaque étape montre les appels à l'API Proxmox avant de les exécuter. Rien n'est appliqué sans confirmation.</div></div>
  ${installed ? `<div class="okbox">Ceph est déjà initialisé sur ce cluster. Cet écran sert à vérifier les réseaux. Pour ajouter des disques, va dans « Disques & OSD ».</div>` : ""}
  <div class="content">
    <section class="card" style="display:flex;flex-direction:column;gap:18px">
      <div><h2>1 · Réseaux Ceph</h2><div class="sub">${d.configured ? "Lus dans le ceph.conf existant." : "Saisis les réseaux, puis « Vérifier » cherche l'interface de chaque nœud dans ces réseaux."}</div></div>
      <div class="grid">
        <label class="f">Réseau public (clients, MON)<input class="in mono" id="pub" value="${esc(d.public)}" placeholder="10.10.0.0/24"></label>
        <label class="f">Réseau cluster (réplication OSD)<input class="in mono" id="clu" value="${esc(d.cluster)}" placeholder="10.20.0.0/24"></label>
      </div>
      ${d.nodes.length ? `<div class="tablewrap"><table><thead><tr><th>Nœud</th><th>Interface publique</th><th>Interface cluster</th><th>MTU</th><th>Test</th>${installed ? "" : "<th>Moniteur</th>"}</tr></thead><tbody>
      ${d.nodes.map((n) => `<tr><td><strong>${esc(n.node)}</strong></td><td class="mono">${esc(n.public)}</td><td class="mono">${esc(n.cluster)}</td>
        <td class="${n.ok ? "" : "amber"}">${esc(n.mtu)}</td><td class="${n.ok ? "good" : "amber"}">● ${esc(n.test)}</td>
        ${installed ? "" : `<td><label class="check" style="min-height:0"><input type="checkbox" class="mon" value="${esc(n.node)}" checked>MON</label></td>`}</tr>`).join("")}
      </tbody></table></div>` : `<div class="warnbox">Saisis les deux réseaux puis clique sur « Vérifier sur les nœuds ».</div>`}
      ${d.nodes.some((n) => /MTU/.test(n.test)) ? `<div class="warnbox"><strong style="color:var(--amber)">MTU incohérent.</strong> Un MTU différent sur le réseau cluster fait « flapper » les OSD. Aligne tous les nœuds avant de continuer.</div>` : ""}
      ${d.nodes.some((n) => /aucune/.test(n.test)) ? `<div class="warnbox"><strong style="color:var(--amber)">Interface manquante.</strong> Au moins un nœud n'a pas d'adresse dans ces réseaux.</div>` : ""}
      <div style="display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap"><button class="btn" id="verify">Vérifier sur les nœuds</button></div>
    </section>
    ${installed ? "" : `<section class="card" style="display:flex;flex-direction:column;gap:14px">
      <div><h2>2 · Initialiser Ceph</h2><div class="sub">Écrit la configuration, crée les moniteurs cochés et deux managers.
      Prérequis : paquets Ceph installés sur chaque nœud (assistant Ceph de Proxmox ou « pveceph install »).</div></div>
      <div style="display:flex;justify-content:flex-end"><button class="btnp" id="init">Préparer l'initialisation</button></div></section>`}
    <section class="card"><h2>Ensuite</h2><div class="sub" style="margin-top:6px">3 · <a href="#/disques">Créer les OSD</a> sur chaque nœud · 4 · <a href="#/pools">Créer les pools</a> et leur stockage Proxmox · 5 · <a href="#/diagnostic">Vérifier les conseils de configuration</a></div></section>
  </div>`;
  $("#verify").onclick = () => deploy($("#pub").value.trim(), $("#clu").value.trim()).catch(fail);
  const i = $("#init");
  if (i) i.onclick = () => openAction("ceph_init", { network: $("#pub").value.trim(), cluster_network: $("#clu").value.trim(), mon_nodes: $$(".mon:checked").map((c) => c.value) });
}

/* ============ Disques & OSD ============ */
let currentNode = null;
async function disks() {
  const o = await api("/api/overview");
  if (!o.nodes.some((n) => n.name === currentNode)) currentNode = o.nodes[0]?.name;
  if (!currentNode) { view.innerHTML = `<div class="empty">Aucun nœud.</div>`; return; }
  const [rows, osds] = await Promise.all([api(`/api/nodes/${encodeURIComponent(currentNode)}/disks`), api(`/api/nodes/${encodeURIComponent(currentNode)}/osds`)]);
  const byId = Object.fromEntries(osds.map((x) => [x.id, x]));
  const free = rows.filter((r) => r.usage === "libre");
  const fast = rows.filter((r) => /NVME|SSD/.test(r.type));
  view.innerHTML = `
  <div class="split">
    <aside class="side"><div class="lbl" style="margin-bottom:6px">Nœud</div>
      ${o.nodes.map((n) => `<label><input type="radio" name="node" value="${esc(n.name)}" ${n.name === currentNode ? "checked" : ""}>${esc(n.name)}<span class="dot ${n.online ? "ok" : "err"}"></span></label>`).join("")}
      <div class="legend" style="margin-top:18px;flex-direction:column;gap:6px"><span><span class="dot ok"></span> up / in</span><span><span class="dot warn"></span> up / out</span><span><span class="dot err"></span> down</span></div>
    </aside>
    <div class="content">
      <div class="row" style="align-items:center"><h1>${rows.length} disques sur ${esc(currentNode)}</h1></div>
      <div class="tablewrap"><table><thead><tr><th>Disque</th><th>Modèle</th><th>Type</th><th>Taille</th><th>SMART</th><th>Usage</th><th>Action</th></tr></thead><tbody>
      ${rows.map((r) => {
        const m = r.usage.match(/osd\.(\d+)/); const os = m ? byId[+m[1]] : null;
        const st = os ? (os.status !== "up" ? "err" : os.in ? "ok" : "warn") : null;
        return `<tr class="${r.failed ? "bad" : ""}"><td class="mono"><strong>${esc(r.dev)}</strong></td><td>${esc(r.model)}</td><td>${esc(typeLabel(r.type))}</td>
        <td>${fmtBytes(r.size)}</td><td class="${r.failed ? "badt" : "good"}">● ${esc(r.health)}</td>
        <td class="${r.failed ? "badt" : ""}">${st ? `<span class="dot ${st}" style="margin-right:8px"></span>` : ""}${esc(r.usage)}${os ? ` <span class="sub">· ${os.status}/${os.in ? "in" : "out"}${os.used ? ` · ${Math.round(os.used)} %` : ""}</span>` : ""}</td>
        <td>${m ? `<select class="mini osdact" data-osd="${m[1]}" aria-label="Actions sur osd.${m[1]}"><option value="">Actions…</option>
            ${os && os.in ? `<option value="osd_out">Sortir (out)</option>` : `<option value="osd_in">Remettre (in)</option>`}
            <option value="osd_restart">Redémarrer</option><option value="scrub">Scrub</option><option value="deep">Deep-scrub</option>
            <option value="osd_destroy">Détruire…</option></select>`
          : r.usage === "libre" ? `<button class="btn mini" data-new="${esc(r.dev)}">Créer un OSD</button>` : ""}</td></tr>`;
      }).join("")}
      </tbody></table></div>
      <section class="card" id="newosd" style="display:flex;flex-direction:column;gap:14px">
        <h2>Créer un OSD</h2>
        ${free.length ? `<div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr))">
          <label class="f">Disque (sera effacé)<select class="in" id="ndev">${free.map((r) => `<option value="${esc(r.dev)}">${esc(r.dev)} · ${esc(r.model)} · ${fmtBytes(r.size)}</option>`).join("")}</select></label>
          <label class="f">DB/WAL sur<select class="in" id="ndb"><option value="">même disque</option>${fast.map((r) => `<option value="${esc(r.dev)}">${esc(r.dev)} · ${esc(r.model)}</option>`).join("")}</select></label>
          <label class="f">Classe<select class="in" id="ncls"><option value="">automatique</option><option>hdd</option><option>ssd</option><option>nvme</option></select></label>
        </div><div style="display:flex;justify-content:flex-end"><button class="btnp" id="nbtn">Préparer la création</button></div>`
        : `<div class="sub">Aucun disque libre sur ${esc(currentNode)}. Un disque déjà partitionné doit d'abord être effacé dans Proxmox (Disques › Wipe).</div>`}
      </section>
    </div>
  </div>`;
  $$('input[name="node"]').forEach((i) => (i.onchange = () => { currentNode = i.value; route(); }));
  $$(".osdact").forEach((s) => (s.onchange = () => {
    const v = s.value, osd = +s.dataset.osd; s.value = "";
    if (!v) return;
    if (v === "scrub" || v === "deep") openAction("osd_scrub", { osd, deep: v === "deep" });
    else openAction(v, { osd });
  }));
  $$("[data-new]").forEach((b) => (b.onclick = () => { $("#ndev").value = b.dataset.new; $("#newosd").scrollIntoView({ behavior: "smooth" }); }));
  const nb = $("#nbtn");
  if (nb) nb.onclick = () => openAction("osd_create", { node: currentNode, dev: $("#ndev").value, db_dev: $("#ndb").value, device_class: $("#ncls").value });
}

/* ============ Pools ============ */
const fmtPct = (v) => { v = Number(v) || 0; return v === 0 ? "0 %" : v < 0.1 ? "< 0,1 %" : `${v.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`; };
const POOL_GROUPS = [
  ["rbd", "Disques de VM et conteneurs", "RBD"],
  ["cephfs", "Système de fichiers", "CephFS"],
  ["rgw", "Stockage objet S3", "RGW"],
  ["sys", "Système", "Système"],
];
const poolGroup = (p) => (p.app === "mgr" || (p.name.startsWith(".") && p.app !== "rgw") ? "sys" : ["rbd", "cephfs", "rgw"].includes(p.app) ? p.app : "sys");
const poolIssue = (p) => {
  if (p.type === "erasure") return "";
  if (p.size && p.size < 3) return `size ${p.size} : moins de 3 copies`;
  if (p.min_size && p.min_size < 2) return `min_size ${p.min_size} : risque de perte de données`;
  if (p.size && p.min_size === p.size) return `min_size = size : la moindre panne bloque les écritures`;
  return "";
};
let poolFilter = "all", poolQuery = "", poolOpen = { rgw: false };

async function pools() {
  const [ps, rules] = await Promise.all([api("/api/pools"), api("/api/rules").catch(() => ["replicated_rule"])]);
  window._pools = { ps, rules };
  const total = ps.reduce((a, p) => a + (p.bytes_used || 0), 0);
  const counts = Object.fromEntries(POOL_GROUPS.map(([k]) => [k, ps.filter((p) => poolGroup(p) === k).length]));
  view.innerHTML = `
  <div class="row" style="align-items:center">
    <div><h1>Pools</h1><div class="sub">${ps.length} pools · ${fmtBytes(total)} utilisés${ps.some(poolIssue) ? ` · <span class="amber">${ps.filter(poolIssue).length} à vérifier</span>` : ""}</div></div>
    <button class="btnp" id="pnew">Créer un pool</button>
  </div>
  <div class="ptools">
    <div class="seg" role="group" aria-label="Filtrer par usage">
      <button data-pf="all" class="${poolFilter === "all" ? "on" : ""}">Tous <span class="n">${ps.length}</span></button>
      ${POOL_GROUPS.filter(([k]) => counts[k]).map(([k, , s]) => `<button data-pf="${k}" class="${poolFilter === k ? "on" : ""}">${s} <span class="n">${counts[k]}</span></button>`).join("")}
    </div>
    <input class="in psearch" id="pq" type="search" placeholder="Rechercher un pool" aria-label="Rechercher un pool" value="${esc(poolQuery)}">
  </div>
  <div id="plist"></div>`;
  const draw = () => {
    const q = poolQuery.trim().toLowerCase();
    const shown = ps.filter((p) => (poolFilter === "all" || poolGroup(p) === poolFilter) && (!q || p.name.toLowerCase().includes(q)));
    $("#plist").innerHTML = POOL_GROUPS.map(([k, label, short]) => {
      const rows = shown.filter((p) => poolGroup(p) === k);
      if (!rows.length) return "";
      const open = q || poolFilter !== "all" || poolOpen[k] !== false;
      const used = rows.reduce((a, p) => a + (p.bytes_used || 0), 0);
      return `<section class="pgroup">
        <button class="pghead" data-pg="${k}" aria-expanded="${open}">
          <span class="chev" aria-hidden="true">${open ? "▾" : "▸"}</span><strong>${label}</strong>
          <span class="sub">${short} · ${rows.length} pool${rows.length > 1 ? "s" : ""} · ${fmtBytes(used)}</span></button>
        ${open ? `<div class="prows">${rows.map((p) => {
          const issue = poolIssue(p), hi = p.percent >= 75;
          return `<button class="prow" data-pool="${esc(p.name)}" aria-label="Gérer le pool ${esc(p.name)}">
            <span class="pname" title="${esc(p.name)}">${issue ? `<span class="dot warn" title="${esc(issue)}"></span>` : ""}${esc(p.name)}</span>
            <span class="pmeta">${p.type === "erasure" ? "EC" : `${esc(p.size)} / ${esc(p.min_size)}`}</span>
            <span class="pmeta">${esc(p.pg)} PG${p.autoscale === "on" ? " · auto" : ""}</span>
            <span class="pmeta pstor">${esc(p.storage || "—")}</span>
            <span class="pusage"><span class="bar"><i style="width:${Math.max(p.percent > 0 ? 1.5 : 0, Math.min(100, p.percent))}%;${hi ? "background:var(--amber)" : ""}"></i></span>
              <span class="pnum"><span>${fmtBytes(p.bytes_used)}</span><span class="${hi ? "amber" : "sub"}">${fmtPct(p.percent)}</span></span></span>
            <span class="chev" aria-hidden="true">›</span></button>`;
        }).join("")}</div>` : ""}</section>`;
    }).join("") || `<div class="empty">Aucun pool ne correspond.</div>`;
    $$("[data-pg]").forEach((b) => (b.onclick = () => { const k = b.dataset.pg; poolOpen[k] = b.getAttribute("aria-expanded") !== "true"; draw(); }));
    $$("[data-pool]").forEach((b) => (b.onclick = () => poolDrawer(ps.find((p) => p.name === b.dataset.pool), rules)));
  };
  draw();
  $$("[data-pf]").forEach((b) => (b.onclick = () => { poolFilter = b.dataset.pf; $$("[data-pf]").forEach((x) => x.classList.toggle("on", x === b)); draw(); }));
  $("#pq").oninput = (e) => { poolQuery = e.target.value; draw(); };
  $("#pnew").onclick = () => poolCreateDrawer(rules);
}

function drawer(title, html) {
  let d = $("#drawer");
  if (!d) { d = document.createElement("dialog"); d.id = "drawer"; d.className = "drawer"; d.setAttribute("aria-labelledby", "drw-title"); document.body.appendChild(d); }
  d.innerHTML = `<div class="dhead"><h2 id="drw-title">${title}</h2><button class="btn plain mini" id="drwx" aria-label="Fermer">✕</button></div><div class="dbody">${html}</div>`;
  $("#drwx", d).onclick = () => d.close();
  d.onclick = (e) => { if (e.target === d) d.close(); };
  d.showModal();
  return d;
}

function poolDrawer(p, rules) {
  const ec = p.type === "erasure", issue = poolIssue(p), sys = p.name.startsWith(".");
  const d = drawer(esc(p.name), `
    ${issue ? `<div class="warnbox">${esc(issue)}</div>` : ""}
    <dl class="kv">
      <dt>Usage</dt><dd>${esc(p.app)}</dd>
      <dt>Protection</dt><dd>${ec ? "erasure coding" : `${esc(p.size)} copies, écritures dès ${esc(p.min_size)}`}</dd>
      <dt>Règle CRUSH</dt><dd>${esc(p.rule)}</dd>
      <dt>Placement groups</dt><dd>${esc(p.pg)}${p.autoscale === "on" ? " (autoscaler actif)" : ""}</dd>
      <dt>Utilisé</dt><dd>${fmtBytes(p.bytes_used)} · ${fmtPct(p.percent)}</dd>
      <dt>Stockage Proxmox</dt><dd>${esc(p.storage || "aucun")}</dd>
    </dl>
    <form id="ef" class="dform" onsubmit="return false">
      <div class="lbl">Modifier</div>
      ${ec ? "" : `<div class="g2"><label class="f">Copies (size)<input class="in" name="size" type="number" min="1" max="7" value="${esc(p.size)}"></label>
      <label class="f">min_size<input class="in" name="min_size" type="number" min="1" max="7" value="${esc(p.min_size)}"></label></div>
      <label class="f">Règle CRUSH<select class="in" name="rule">${rules.map((r) => `<option ${r === p.rule ? "selected" : ""}>${esc(r)}</option>`).join("")}</select></label>`}
      <div class="g2"><label class="f">Autoscaler<select class="in" name="pg_autoscale">${["on", "warn", "off"].map((m) => `<option ${m === p.autoscale ? "selected" : ""}>${m}</option>`).join("")}</select></label>
      <label class="f">pg_num<input class="in" name="pg_num" type="number" min="1" value="${esc(p.pg)}"></label></div>
      <label class="f">Taille cible<input class="in" name="target_size" placeholder="inchangée (ex. 2 To)"></label>
      <button class="btnp" id="esave">Préparer les changements</button>
    </form>
    ${sys ? "" : `<div class="dzone"><div><strong>Supprimer ce pool</strong><div class="sub" style="font-size:13px">Détruit toutes ses données. Confirmation par saisie du nom.</div></div>
      <button class="btn plain mini" id="edel" style="color:var(--red-t);border-color:var(--red-line)">Supprimer…</button></div>`}`);
  const f = $("#ef", d);
  $("#esave", d).onclick = () => { const v = Object.fromEntries(new FormData(f)); v.name = p.name; d.close(); openAction("pool_update", v); };
  const del = $("#edel", d); if (del) del.onclick = () => { d.close(); openAction("pool_delete", { name: p.name, remove_storage: true }); };
}

/* --- assistant de protection : disponibilité et efficacité --- */
function protectionModel(v, hosts) {
  const ec = v.protection === "ec";
  const k = +v.k || 0, m = +v.m || 0, size = +v.size || 0, ms = +v.min_size || 0;
  const n = ec ? k + m : size;                       // morceaux placés
  const minw = ec ? k + 1 : ms;                      // min_size (EC : k+1 par défaut dans Ceph)
  const eff = ec ? (n ? k / n : 0) : (size ? 1 / size : 0);
  const domain = hosts >= n ? "host" : "osd";
  const lose = ec ? m : size - 1;                    // pannes sans perte de données
  const io = Math.max(0, n - minw);                  // pannes sans blocage des écritures
  const issues = [];
  if (!ec && ms > size) issues.push(["err", "min_size ne peut pas dépasser size."]);
  if (!ec && size < 3) issues.push(["warn", `${size} copie${size > 1 ? "s" : ""} seulement : une seconde panne pendant la reconstruction peut perdre des données.`]);
  if (!ec && ms < 2) issues.push(["err", "min_size 1 : Ceph accepte d'écrire avec une seule copie. C'est la première cause de perte de données."]);
  if (!ec && ms === size && size > 0) issues.push(["warn", "min_size = size : la moindre panne bloque les écritures du pool."]);
  if (ec && n && io === 0) issues.push(["warn", `En EC ${k}+${m}, Ceph exige ${k + 1} morceaux pour écrire (min_size = k+1) : la moindre panne bloque les écritures. Prends m ≥ 2 pour rester disponible pendant une panne.`]);
  if (domain === "osd") issues.push(["warn", `${hosts} nœud(s) pour ${n} ${ec ? "morceaux" : "copies"} : plusieurs morceaux iront sur le même nœud. La perte d'un seul nœud peut bloquer ou perdre des données.`]);
  if (ec && v.application !== "rbd") issues.push(["info", "Un pool EC sert surtout aux disques de VM (rbd) ou aux données S3. Les métadonnées CephFS doivent rester en réplication."]);
  if (ec) issues.push(["info", "En EC, Proxmox crée aussi un petit pool répliqué pour les métadonnées. Les petites écritures aléatoires sont plus lentes qu'en réplication."]);
  return { ec, k, m, size, n, minw, eff, domain, lose, io, issues };
}

function protectionPanel(md, rawFree, hosts) {
  const unit = md.domain === "host" ? "nœud" : "disque";
  const pl = (x) => (x > 1 ? "s" : "");
  const level = md.issues.some((i) => i[0] === "err") ? "err" : md.issues.some((i) => i[0] === "warn") ? "warn" : "ok";
  const verdict = { ok: "Bonne protection", warn: "Protection à vérifier", err: "Configuration risquée" }[level];
  const blocks = Array.from({ length: Math.min(md.n, 16) }, (_, i) => {
    const parity = md.ec ? i >= md.k : i > 0;
    return `<span class="blk ${parity ? "par" : ""}" title="${md.ec ? (parity ? "parité" : "données") : (i ? "copie" : "original")}"></span>`;
  }).join("");
  return `
    <div class="pa-head"><span class="dot ${level === "ok" ? "ok" : level}"></span><strong>${verdict}</strong>
      <span class="sub">${md.ec ? `EC ${md.k}+${md.m}` : `réplica ${md.size}/${md.min_size ?? ""}`}</span></div>
    <div class="pa-blocks" aria-hidden="true">${blocks}<span class="sub">${md.ec ? `${md.k} données + ${md.m} parité` : `${md.size} copie${pl(md.size)}`}, une par ${unit}</span></div>
    <div class="pa-grid">
      <div><b>${md.lose}</b><span>${unit}${pl(md.lose)} perdu${pl(md.lose)} sans perte de données</span></div>
      <div><b class="${md.io === 0 ? "badt" : ""}">${md.io}</b><span>${unit}${pl(md.io)} en panne sans bloquer les écritures</span></div>
      <div><b>${Math.round(md.eff * 100)} %</b><span>efficacité : 1 To utile coûte ${md.eff ? (1 / md.eff).toLocaleString("fr-FR", { maximumFractionDigits: 2 }) : "–"} To bruts</span></div>
      <div><b>${rawFree ? "≈ " + fmtBytes(rawFree * md.eff) : "—"}</b><span>utiles sur ${fmtBytes(rawFree)} bruts libres du cluster</span></div>
    </div>
    <div class="pa-eff" aria-hidden="true"><i style="width:${Math.round(md.eff * 100)}%"></i></div>
    ${md.issues.map(([s, t]) => `<div class="pa-note ${s}"><span class="dot ${s === "info" ? "off" : s}"></span>${esc(t)}</div>`).join("")}
    <div class="sub" style="font-size:12px">Domaine de panne : ${md.domain === "host" ? `nœud (${hosts} disponibles)` : "disque (pas assez de nœuds)"}. Estimation hors remplissage maximal conseillé (~80 %).</div>`;
}

function poolCreateDrawer(rules) {
  const d = drawer("Nouveau pool", `
    <form id="pf" class="dform" onsubmit="return false">
      <label class="f">Nom<input class="in" name="name" placeholder="vm-archive" required></label>
      <div class="g2"><label class="f">Usage<select class="in" name="application"><option value="rbd">Disques de VM (rbd)</option><option value="cephfs">CephFS</option><option value="rgw">Objet (rgw)</option></select></label>
      <label class="f">Protection<select class="in" name="protection"><option value="rep">Réplication</option><option value="ec">Erasure coding</option></select></label></div>
      <div><div class="lbl" style="margin-bottom:8px">Préréglages</div><div class="presets" id="presets"></div></div>
      <div class="rep g2"><label class="f">Copies (size)<input class="in" name="size" type="number" min="1" max="7" value="3"></label>
        <label class="f">min_size<input class="in" name="min_size" type="number" min="1" max="7" value="2"></label></div>
      <label class="f rep">Règle CRUSH<select class="in" name="rule">${rules.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label>
      <div class="ec g2" hidden><label class="f">Données (k)<input class="in" name="k" type="number" min="2" max="16" value="4"></label>
        <label class="f">Parité (m)<input class="in" name="m" type="number" min="1" max="8" value="2"></label></div>
      <label class="f ec" hidden>Classe de disques<select class="in" name="device_class"><option value="">toutes</option><option>hdd</option><option>ssd</option><option>nvme</option></select></label>
      <section class="pa" id="pa" aria-live="polite"><div class="sub">Calcul de la protection…</div></section>
      <div class="g2"><label class="f">Autoscaler<select class="in" name="pg_autoscale"><option value="on">activé</option><option value="warn">avertir</option><option value="off">désactivé</option></select></label>
      <label class="f">Taille cible<input class="in" name="target_size" placeholder="facultatif"></label></div>
      <label class="check"><input type="checkbox" name="add_storage" checked>Ajouter comme stockage Proxmox</label>
      <button class="btnp" id="pcreate">Préparer la création</button>
    </form>`);
  const f = $("#pf", d);
  let hosts = 0, rawFree = 0;
  const setMode = () => { const ec = f.protection.value === "ec"; $$(".rep", f).forEach((x) => (x.hidden = ec)); $$(".ec", f).forEach((x) => (x.hidden = !ec)); };
  const update = () => {
    const v = Object.fromEntries(new FormData(f));
    $("#pa", d).innerHTML = protectionPanel({ ...protectionModel(v, hosts), min_size: +v.min_size }, rawFree, hosts);
  };
  const presets = () => {
    const list = [
      { id: "r3", label: "Réplica 3/2", hint: "standard, VM", p: { protection: "rep", size: 3, min_size: 2 }, need: 3 },
      { id: "r4", label: "Réplica 4/2", hint: "2 salles", p: { protection: "rep", size: 4, min_size: 2 }, need: 4 },
      { id: "e21", label: "EC 2+1", hint: "petit cluster", p: { protection: "ec", k: 2, m: 1 }, need: 3 },
      { id: "e42", label: "EC 4+2", hint: "capacité", p: { protection: "ec", k: 4, m: 2 }, need: 6 },
      { id: "e83", label: "EC 8+3", hint: "archive", p: { protection: "ec", k: 8, m: 3 }, need: 11 },
    ];
    $("#presets", d).innerHTML = list.map((x) => `<button type="button" class="preset" data-pre="${x.id}" ${hosts && hosts < x.need ? `title="Demande ${x.need} nœuds, tu en as ${hosts}"` : ""}>
      <strong>${x.label}</strong><span>${hosts && hosts < x.need ? `<span class="amber">${x.need} nœuds requis</span>` : x.hint}</span></button>`).join("");
    $$("[data-pre]", d).forEach((b) => (b.onclick = () => {
      const x = list.find((y) => y.id === b.dataset.pre);
      Object.entries(x.p).forEach(([k, val]) => (f[k].value = val));
      $$("[data-pre]", d).forEach((y) => y.classList.toggle("on", y === b));
      setMode(); update();
    }));
    $('[data-pre="r3"]', d).classList.add("on");
  };
  f.addEventListener("input", () => { $$("[data-pre]", d).forEach((y) => y.classList.remove("on")); update(); });
  f.protection.onchange = () => { setMode(); update(); };
  presets(); update();
  Promise.all([api("/api/overview"), api("/api/crush")]).then(([o, c]) => {
    const hs = []; const walkB = (b) => { if (b.type === "host") hs.push(b); (b.children || []).forEach((x) => x.type !== "osd" && walkB(x)); };
    c.roots.forEach(walkB);
    hosts = hs.length || o.nodes.length;
    rawFree = Math.max(0, (o.bytes_total || 0) - (o.bytes_used || 0));
    presets(); update();
  }).catch(() => {});
  $("#pcreate", d).onclick = () => { const v = Object.fromEntries(new FormData(f)); v.add_storage = f.add_storage.checked; d.close(); openAction("pool_create", v); };
  f.name.focus();
}

/* ============ CRUSH ============ */
async function crush() {
  const c = await api("/api/crush");
  const osdChip = (o) => `<div class="osd ${o.status !== "up" ? "down" : o.in ? "" : "out"}" title="${esc(o.name)} · ${esc(o.status)}/${o.in ? "in" : "out"}">
    <strong style="color:var(--strong)">${esc(o.name)}</strong><span class="sub">${esc(o.class)} · ${o.weight}</span>
    <div class="bar"><i style="width:${Math.min(100, o.used)}%;background:${o.used >= 85 ? "var(--red)" : o.used >= 75 ? "var(--amber)" : "var(--orange)"}"></i></div><span class="sub">${o.used} %</span></div>`;
  const bucket = (b, depth) => b.type === "osd" ? "" : `<div class="bucket" style="${depth ? "" : "border-color:var(--orange)"}">
    <div class="row" style="align-items:center"><div><span class="lbl">${esc(b.type)}</span> <strong style="color:var(--strong);font-size:16px">${esc(b.name)}</strong></div>
    <span class="sub">${b.up}/${b.osds} OSD up · poids ${b.weight} · ${b.used} % moyen</span></div>
    ${b.children.some((x) => x.type === "osd") ? `<div class="osds">${b.children.filter((x) => x.type === "osd").map(osdChip).join("")}</div>` : ""}
    ${b.children.some((x) => x.type !== "osd") ? `<div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))">${b.children.filter((x) => x.type !== "osd").map((x) => bucket(x, depth + 1)).join("")}</div>` : ""}
  </div>`;
  const all = []; const leaves = (b) => b.children.forEach((x) => (x.type === "osd" ? all.push(x) : leaves(x))); c.roots.forEach(leaves);
  const up = all.filter((o) => o.status === "up" && o.in).map((o) => o.used);
  view.innerHTML = `
  <div class="row"><div><h1>CRUSH map</h1><div class="sub">Comment Ceph place les données : arborescence des racines, nœuds et OSD, et règles de placement.</div></div></div>
  <section class="grid">
    <div class="tile"><b>${all.length}</b>OSD dans la map</div>
    <div class="tile"><b>${up.length ? Math.min(...up).toFixed(0) : 0} → ${up.length ? Math.max(...up).toFixed(0) : 0} %</b>remplissage min → max</div>
    <div class="tile"><b>${c.rules.length}</b>règles de placement</div>
  </section>
  <div class="legend"><span><span class="dot ok"></span> up / in</span><span><span class="dot warn"></span> up / out</span><span><span class="dot err"></span> down</span><span>barre : remplissage de l'OSD</span></div>
  ${c.roots.map((r) => bucket(r, 0)).join("")}
  <div class="lbl">Règles de placement</div>
  <div class="tablewrap"><table><thead><tr><th>Règle</th><th>Type</th><th>Racine</th><th>Classe de disques</th><th>Domaine de panne</th><th>Pools</th></tr></thead><tbody>
  ${c.rules.map((r) => `<tr><td><strong>${esc(r.name)}</strong></td><td>${r.type === "erasure" ? "erasure coding" : "réplication"}</td><td>${esc(r.root)}</td>
    <td>${r.device_class ? esc(r.device_class) : `<span class="amber">toutes</span>`}</td><td>${esc(r.failure_domain)}</td><td>${r.pools.map(esc).join(", ") || "—"}</td></tr>`).join("")}
  </tbody></table></div>
  <details class="card"><summary style="cursor:pointer;color:var(--orange-t)">CRUSH map brute (lecture seule)</summary><pre class="log" style="margin-top:12px">${esc(c.text || "Non disponible.")}</pre></details>`;
}

/* ============ Maintenance ============ */
async function maintenance() {
  const [o, fl] = await Promise.all([api("/api/overview"), api("/api/flags")]);
  const desc = { noout: "Ne pas sortir les OSD arrêtés (maintenance courte)", norebalance: "Pas de rééquilibrage", norecover: "Pas de récupération",
    nobackfill: "Pas de backfill", noscrub: "Pas de scrub", "nodeep-scrub": "Pas de deep-scrub", noup: "Les OSD ne peuvent pas repasser up",
    nodown: "Les OSD ne sont pas marqués down", pause: "Toutes les I/O suspendues" };
  view.innerHTML = `
  <div><h1>Maintenance</h1><div class="sub">Maintenance d'un nœud, redémarrages progressifs et flags du cluster. Chaque opération attend que Ceph soit sain avant de continuer.</div></div>
  <div class="lbl">Mettre un nœud en maintenance</div>
  <section class="grid">${o.nodes.map((n) => `<div class="card" style="display:flex;flex-direction:column;gap:12px">
    <div class="stat"><span class="dot ${n.online ? "ok" : "err"}"></span><div><strong>${esc(n.name)}</strong><span>${esc(n.detail)}</span></div></div>
    <button class="btn" data-maint="${esc(n.name)}">Mettre en maintenance</button></div>`).join("")}</section>
  <div class="sub" style="font-size:14px">Pose noout et norebalance, attend que tu fasses ta maintenance (mises à jour, redémarrage), puis attend le retour du nœud et des PG avant de retirer les flags.</div>
  <div class="lbl">Redémarrage progressif des services Ceph</div>
  <section class="card" style="display:flex;flex-direction:column;gap:14px">
    <div class="sub">Un OSD à la fois, avec attente du retour à active+clean entre chaque. Utile après une mise à jour des paquets Ceph.</div>
    <div style="display:flex;flex-wrap:wrap;gap:6px 22px">${o.nodes.map((n) => `<label class="check"><input type="checkbox" class="rr" value="${esc(n.name)}" checked>${esc(n.name)}</label>`).join("")}
    <label class="check"><input type="checkbox" id="rrmon">inclure les moniteurs</label></div>
    <div style="display:flex;justify-content:flex-end"><button class="btnp" id="rrgo">Préparer le redémarrage</button></div>
  </section>
  <div class="lbl">Flags du cluster</div>
  <div class="tablewrap"><table><thead><tr><th>Flag</th><th>Effet</th><th>État</th><th>Action</th></tr></thead><tbody>
  ${fl.map((f) => `<tr><td class="mono"><strong>${esc(f.name)}</strong></td><td>${esc(desc[f.name] || f.description || "")}</td>
    <td>${f.value ? `<span class="amber">● posé</span>` : `<span class="sub">○ non posé</span>`}</td>
    <td><button class="btn mini" data-flag="${esc(f.name)}" data-v="${f.value ? 0 : 1}">${f.value ? "Retirer" : "Poser"}</button></td></tr>`).join("")}
  </tbody></table></div>`;
  $$("[data-maint]").forEach((b) => (b.onclick = () => openAction("node_maintenance", { node: b.dataset.maint })));
  $$("[data-flag]").forEach((b) => (b.onclick = () => openAction("flag_set", { flag: b.dataset.flag, value: b.dataset.v === "1" })));
  $("#rrgo").onclick = () => openAction("rolling_restart", { nodes: $$(".rr:checked").map((c) => c.value), include_mon: $("#rrmon").checked });
}

/* ============ Diagnostic ============ */
let logFilter = "all";
async function diagnostic() {
  const [d, adv] = await Promise.all([api("/api/diagnostic"), api("/api/advisor")]);
  const total = d.pgs.reduce((a, s) => a + s.count, 0);
  view.innerHTML = `
  <div class="row"><div><h1>Diagnostic</h1><div class="sub">Alertes Ceph expliquées, conseils de configuration et journal du cluster.</div></div>
    <span class="chip ${d.health === "HEALTH_OK" ? "" : "chipo"}" style="height:32px;font-size:14px">${esc(d.health || "?")}</span></div>
  <div class="lbl">Alertes en cours</div>
  ${d.checks.length ? d.checks.map((c) => `<section class="card" style="display:flex;flex-direction:column;gap:10px;border-color:${c.severity === "HEALTH_ERR" ? "var(--red)" : "var(--line)"}">
    <div class="row" style="align-items:center"><div style="display:flex;gap:12px;align-items:center"><span class="dot ${c.severity === "HEALTH_ERR" ? "err" : "warn"}"></span>
      <h2 style="font-size:18px">${esc(c.title)}</h2></div><span class="mono sub">${esc(c.code)}${c.muted ? " · muet" : ""}</span></div>
    <div style="color:var(--soft)">${esc(c.message)}</div>
    <div><strong>Pourquoi :</strong> ${esc(c.why)}</div>
    <ol style="margin:0;padding-left:20px;line-height:1.7">${c.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
    ${c.detail.length ? `<details><summary style="cursor:pointer;color:var(--orange-t)">Détail (${c.detail.length})</summary><pre class="log" style="margin-top:8px">${c.detail.map(esc).join("\n")}</pre></details>` : ""}
    ${c.link ? `<div><a class="btn" href="${esc(c.link)}">Y aller</a></div>` : ""}</section>`).join("")
    : `<div class="okbox">Aucune alerte : le cluster est en bonne santé.</div>`}
  <div class="lbl">État des placement groups</div>
  <section class="card" style="display:flex;flex-direction:column;gap:8px">${d.pgs.map((s) => `<div style="display:flex;gap:12px;align-items:center">
    <span class="mono" style="flex:0 0 340px;max-width:60%;${s.state_name.startsWith("active+clean") ? "" : "color:var(--amber)"}">${esc(s.state_name)}</span>
    <div class="bar" style="flex:1;margin:0"><i style="width:${pct(s.count, total)}%;background:${s.state_name.startsWith("active+clean") ? "var(--green)" : "var(--amber)"}"></i></div>
    <span style="width:60px;text-align:right">${s.count}</span></div>`).join("")}</section>
  <div class="lbl">Conseils de configuration</div>
  <section class="card" style="display:flex;flex-direction:column;gap:16px">${adv.map((f, i) => `<div class="finding"><span class="dot ${dotFor(f.sev)}"></span>
    <div style="flex:1"><strong style="color:var(--strong)">${esc(f.title)}</strong><div class="sub" style="font-size:14px">${esc(f.detail)}</div></div>
    ${f.action ? `<button class="btn mini" data-fix="${i}">${esc(f.action.label)}</button>` : f.link ? `<a class="btn mini" href="${esc(f.link)}">Voir</a>` : ""}</div>`).join("")}</section>
  <div class="row" style="align-items:center"><div class="lbl">Journal Ceph (le plus récent en haut)</div>
    <div class="seg" role="group" aria-label="Filtrer le journal">${[["all", "Tout"], ["w", "Avertissements"], ["e", "Erreurs"]].map(([k, l]) => `<button data-lf="${k}" class="${logFilter === k ? "on" : ""}">${l}</button>`).join("")}</div></div>
  <div class="log" id="clog"></div>`;
  const draw = () => {
    const lines = d.log.filter((l) => logFilter === "all" || (logFilter === "w" ? /\[(WRN|ERR)\]/.test(l) : /\[ERR\]/.test(l)));
    $("#clog").innerHTML = lines.map((l) => `<div class="${/\[ERR\]/.test(l) ? "e" : /\[WRN\]/.test(l) ? "w" : ""}">${esc(l)}</div>`).join("") || "Aucune ligne.";
  };
  draw();
  $$("[data-lf]").forEach((b) => (b.onclick = () => { logFilter = b.dataset.lf; $$("[data-lf]").forEach((x) => x.classList.toggle("on", x === b)); draw(); }));
  $$("[data-fix]").forEach((b) => (b.onclick = () => { const f = adv[+b.dataset.fix]; openAction(f.action.name, f.action.params); }));
}

/* ============ Objet S3 (RADOS Gateway) ============ */
let rgwTab = "users";
const fmtNum = (n) => (Number(n) || 0).toLocaleString("fr-FR");
const quotaTxt = (q, used) => (q && q.enabled && q.max_size > 0 ? `${fmtBytes(used)} / ${fmtBytes(q.max_size)}` : q && q.enabled && q.max_objects > 0 ? `${fmtNum(q.max_objects)} objets max` : "aucun");
const quotaPct = (q, used) => (q && q.enabled && q.max_size > 0 ? Math.min(100, (100 * used) / q.max_size) : null);

async function rgw() {
  const st = await api("/api/rgw/status");
  if (!st.configured) return rgwSetup(st);
  const canWrite = st.write;
  let users = [], buckets = [], err = "";
  if (st.ok) {
    try { [users, buckets] = await Promise.all([api("/api/rgw/users"), api("/api/rgw/buckets")]); } catch (e) { err = e.message; }
  }
  const total = buckets.reduce((a, b) => a + b.size, 0), objs = buckets.reduce((a, b) => a + b.objects, 0);
  window._rgwUsers = users;
  view.innerHTML = `
  <div class="row" style="align-items:center">
    <div><h1>Stockage objet S3</h1><div class="sub">RADOS Gateway · <span class="mono">${esc(st.url)}</span>
      ${st.mode === "demo" ? " · simulée" : ` · <a href="#/objet" id="rgwedit">modifier la connexion</a>`}</div></div>
    <span class="chip ${st.ok ? "" : "chipw"}" style="gap:8px"><span class="dot ${st.ok ? "ok" : "err"}"></span>${st.ok ? "joignable" : "injoignable"}</span>
  </div>
  ${st.ok ? "" : `<div class="errbox">${esc(st.error)}</div>`}
  ${err ? `<div class="errbox">${esc(err)}</div>` : ""}
  ${canWrite ? "" : `<div class="warnbox">Lecture seule : active l'écriture dans <a href="#/clusters">Clusters</a> pour créer des utilisateurs, des clés ou des quotas.</div>`}
  <section class="grid">
    <div class="tile"><b>${users.length}</b>utilisateurs${users.some((u) => u.suspended) ? ` · ${users.filter((u) => u.suspended).length} suspendu(s)` : ""}</div>
    <div class="tile"><b>${buckets.length}</b>buckets</div>
    <div class="tile"><b>${fmtBytes(total)}</b>stockés</div>
    <div class="tile"><b>${fmtNum(objs)}</b>objets</div>
  </section>
  <div class="ptools">
    <div class="seg" role="tablist" aria-label="Vue">
      <button role="tab" data-rt="users" class="${rgwTab === "users" ? "on" : ""}">Utilisateurs <span class="n">${users.length}</span></button>
      <button role="tab" data-rt="buckets" class="${rgwTab === "buckets" ? "on" : ""}">Buckets <span class="n">${buckets.length}</span></button>
    </div>
    ${rgwTab === "users" ? `<button class="btnp" id="unew" ${canWrite ? "" : "disabled"}>Créer un utilisateur</button>`
      : `<button class="btnp" id="bnew" ${canWrite && users.length ? "" : "disabled"}>Créer un bucket</button>`}
  </div>
  <div id="rgwlist"></div>`;
  const list = $("#rgwlist");
  if (rgwTab === "users") {
    list.innerHTML = users.length ? `<div class="prows">${users.map((u, i) => {
      const qp = quotaPct(u.user_quota, u.size);
      return `<button class="prow rrow" data-u="${i}" aria-label="Gérer l'utilisateur ${esc(u.uid)}">
        <span class="pname"><span class="dot ${u.suspended ? "warn" : "ok"}" title="${u.suspended ? "suspendu" : "actif"}"></span>${esc(u.uid)}<span class="sub" style="font-weight:400">${esc(u.name !== u.uid ? u.name : "")}</span></span>
        <span class="pmeta">${u.keys.length} clé${u.keys.length > 1 ? "s" : ""}</span>
        <span class="pmeta">${u.suspended ? `<span class="amber">suspendu</span>` : "actif"}</span>
        <span class="pusage">${qp !== null ? `<span class="bar"><i style="width:${qp}%;${qp >= 85 ? "background:var(--amber)" : ""}"></i></span>` : ""}
          <span class="pnum"><span>${fmtBytes(u.size)} · ${fmtNum(u.objects)} obj.</span><span class="sub">quota ${esc(quotaTxt(u.user_quota, u.size))}</span></span></span>
        <span class="chev" aria-hidden="true">›</span></button>`; }).join("")}</div>` : `<div class="empty">Aucun utilisateur.</div>`;
    $$("[data-u]").forEach((b) => (b.onclick = () => rgwUserDrawer(users[+b.dataset.u], canWrite, buckets)));
    const n = $("#unew"); if (n) n.onclick = () => rgwNewUser();
  } else {
    list.innerHTML = buckets.length ? `<div class="prows">${buckets.map((b, i) => {
      const qp = quotaPct(b.quota, b.size);
      return `<button class="prow rrow" data-b="${i}" aria-label="Gérer le bucket ${esc(b.name)}">
        <span class="pname">${esc(b.name)}</span>
        <span class="pmeta">${esc(b.owner)}</span>
        <span class="pmeta">${fmtNum(b.objects)} obj.</span>
        <span class="pusage">${qp !== null ? `<span class="bar"><i style="width:${qp}%;${qp >= 85 ? "background:var(--amber)" : ""}"></i></span>` : ""}
          <span class="pnum"><span>${fmtBytes(b.size)}</span><span class="sub">quota ${esc(quotaTxt(b.quota, b.size))}</span></span></span>
        <span class="chev" aria-hidden="true">›</span></button>`; }).join("")}</div>` : `<div class="empty">Aucun bucket.</div>`;
    $$("[data-b]").forEach((x) => (x.onclick = () => rgwBucketDrawer(buckets[+x.dataset.b], canWrite, users)));
    const bn = $("#bnew"); if (bn) bn.onclick = () => rgwNewBucket(users);
  }
  $$("[data-rt]").forEach((b) => (b.onclick = () => { rgwTab = b.dataset.rt; route(true); }));
  const ed = $("#rgwedit"); if (ed) ed.onclick = (e) => { e.preventDefault(); rgwSetup(st, true); };
}

function rgwSetup(st, editing) {
  const node = "&lt;nœud&gt;";
  view.innerHTML = `
  <div><h1>Stockage objet S3</h1><div class="sub">La RADOS Gateway expose Ceph en API S3. L'API Proxmox ne la gère pas : Ceph Assist passe par l'API d'administration de la gateway.</div></div>
  ${st.mode === "demo" ? "" : st.pools.length
    ? `<div class="okbox">Des pools RGW existent déjà (${st.pools.map(esc).join(", ")}) : une gateway semble déployée. Passe directement à l'étape 2.</div>`
    : `<div class="warnbox">Aucun pool RGW détecté : la gateway n'est probablement pas encore installée.</div>`}
  <section class="card" style="display:flex;flex-direction:column;gap:12px">
    <h2>1 · Installer la gateway sur un nœud</h2>
    <div class="sub">Sur chaque nœud qui doit servir le S3 (deux pour la haute disponibilité, derrière un répartiteur). Tu peux aussi passer par l'application « Ceph RADOS Gateway » de ta marketplace.</div>
    <pre class="log">apt install radosgw
ceph auth get-or-create client.radosgw.$(hostname -s) osd 'allow rwx' mon 'allow rw' \\
  -o /etc/ceph/ceph.client.radosgw.$(hostname -s).keyring

# dans /etc/pve/ceph.conf (partagé par tous les nœuds)
[client.radosgw.${node}]
    host = ${node}
    keyring = /etc/ceph/ceph.client.radosgw.${node}.keyring
    rgw_frontends = "beast port=7480"

systemctl enable --now ceph-radosgw@radosgw.$(hostname -s)</pre>
  </section>
  <section class="card" style="display:flex;flex-direction:column;gap:12px">
    <h2>2 · Créer l'utilisateur d'administration de Ceph Assist</h2>
    <div class="sub">Sur un nœud, puis récupère access_key et secret_key dans la sortie :</div>
    <pre class="log">${esc(st.admin_cmd)}</pre>
  </section>
  ${st.mode === "demo" ? `<div class="sub">En mode démo, la gateway est simulée. <a href="#/objet" id="back">Retour</a></div>` : `
  <form class="card" id="gf" style="display:flex;flex-direction:column;gap:14px" onsubmit="return false" autocomplete="off">
    <h2>3 · Connecter Ceph Assist à la gateway</h2>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(240px,1fr))">
      <label class="f">URL de la gateway<input class="in mono" name="url" placeholder="http://pve1.lan:7480" value="${esc(st.url || "")}"></label>
      <label class="f">Access key<input class="in mono" name="access_key" value="${esc(editing ? st.access_key : "")}"></label>
      <label class="f">Secret key<input class="in mono" name="secret_key" type="password"></label>
    </div>
    <label class="check"><input type="checkbox" name="verify_ssl" ${st.verify_ssl === false ? "" : "checked"}>Vérifier le certificat TLS (si la gateway est en HTTPS)</label>
    <div id="gres"></div>
    <div style="display:flex;justify-content:flex-end;gap:10px">${editing ? `<button type="button" class="btn plain" id="gforget">Oublier cette gateway</button>` : ""}<button type="button" class="btnp" id="gsave">Tester et enregistrer</button></div>
  </form>`}`;
  const back = $("#back"); if (back) back.onclick = (e) => { e.preventDefault(); route(); };
  const f = $("#gf");
  if (!f) return;
  $("#gsave").onclick = async () => {
    $("#gres").innerHTML = `<div class="sub">Connexion à la gateway…</div>`;
    try {
      const r = await api("/api/rgw/config", { method: "PUT", body: JSON.stringify({ url: f.url.value, access_key: f.access_key.value, secret_key: f.secret_key.value, verify_ssl: f.verify_ssl.checked }) });
      $("#gres").innerHTML = `<div class="okbox">Connectée : ${r.users} utilisateur(s), ${r.buckets} bucket(s).</div>`;
      setTimeout(() => route(), 800);
    } catch (e) { $("#gres").innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
  };
  const fg = $("#gforget"); if (fg) fg.onclick = async () => { if (confirm("Oublier la connexion à la gateway ? (rien n'est modifié sur la gateway)")) { await api("/api/rgw/config", { method: "DELETE" }); route(); } };
}

function secretBox(k, reveal) {
  return `<div class="secret"><div>${reveal ? "<strong>Clé secrète existante.</strong> Ne la partage que par un canal sûr." : "<strong>Copie la clé secrète maintenant.</strong> Elle ne sera plus affichée automatiquement."}</div>
    <label class="f">Access key<div class="cp"><input class="in mono" readonly value="${esc(k.access_key)}"><button type="button" class="btn mini" data-copy="${esc(k.access_key)}">Copier</button></div></label>
    <label class="f">Secret key<div class="cp"><input class="in mono" readonly value="${esc(k.secret_key)}"><button type="button" class="btn mini" data-copy="${esc(k.secret_key)}">Copier</button></div></label></div>`;
}
function wireCopy(root) {
  $$("[data-copy]", root).forEach((b) => (b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = "Copié"; }
    catch { b.previousElementSibling.select(); b.textContent = "⌘C"; }
  }));
}

function typedDelete(root, target, label, onGo) {
  const z = $(".dzone", root);
  $(".dzbtn", z).onclick = () => {
    z.innerHTML = `<div style="flex:1;display:flex;flex-direction:column;gap:10px"><div>Tape <span class="mono" style="color:var(--orange-t)">${esc(target)}</span> pour confirmer.</div>
      <input class="in mono" id="dzin" autocomplete="off"><label class="check" style="min-height:0"><input type="checkbox" id="dzpurge" checked>Supprimer aussi les données</label>
      <div style="display:flex;gap:10px;justify-content:flex-end"><button class="btn plain mini" id="dzno">Annuler</button><button class="btnp mini" id="dzgo" disabled style="background:var(--red);color:#FFFFFF">${label}</button></div><div id="dzerr"></div></div>`;
    $("#dzin", z).oninput = (e) => ($("#dzgo", z).disabled = e.target.value.trim() !== target);
    $("#dzno", z).onclick = () => root.close();
    $("#dzgo", z).onclick = async () => {
      try { await onGo($("#dzin", z).value.trim(), $("#dzpurge", z).checked); root.close(); route(true); }
      catch (e) { $("#dzerr", z).innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
    };
    $("#dzin", z).focus();
  };
}

function quotaForm(q, prefix) {
  return `<label class="check" style="min-height:0"><input type="checkbox" name="${prefix}en" ${q.enabled ? "checked" : ""}>Quota actif</label>
    <div class="g2"><label class="f">Taille max<input class="in" name="${prefix}size" placeholder="ex. 500 Go" value="${q.max_size > 0 ? esc(fmtBytes(q.max_size)) : ""}"></label>
    <label class="f">Objets max<input class="in" name="${prefix}obj" type="number" min="0" placeholder="illimité" value="${q.max_objects > 0 ? q.max_objects : ""}"></label></div>`;
}

function rgwUserDrawer(u, canWrite, buckets) {
  const owned = buckets.filter((b) => b.owner === u.uid);
  const dis = canWrite ? "" : "disabled";
  const d = drawer(esc(u.uid), `
    <dl class="kv"><dt>Nom</dt><dd>${esc(u.name)}</dd><dt>E-mail</dt><dd>${esc(u.email || "—")}</dd>
      <dt>État</dt><dd>${u.suspended ? `<span class="amber">suspendu</span>` : "actif"}</dd>
      <dt>Utilisé</dt><dd>${fmtBytes(u.size)} · ${fmtNum(u.objects)} objets</dd>
      <dt>Buckets</dt><dd>${owned.map((b) => esc(b.name)).join(", ") || "aucun"} (max ${esc(u.max_buckets ?? "?")})</dd>
      ${u.caps.length ? `<dt>Droits admin</dt><dd class="mono">${u.caps.map(esc).join(" ")}</dd>` : ""}</dl>
    <div class="dform"><div class="row" style="align-items:center"><div class="lbl">Clés S3 (AK/SK)</div><button class="btn mini" id="knew" ${dis}>Nouvelle clé</button></div>
      <form id="kform" class="dform" hidden onsubmit="return false" autocomplete="off">
        <div class="seg" role="radiogroup" aria-label="Origine de la clé"><button type="button" class="on" data-km="gen">Générer</button><button type="button" data-km="own">Saisir mes valeurs</button></div>
        <div id="kown" class="dform" hidden>
          <label class="f">Access key<input class="in mono" name="ak" placeholder="16 à 128 lettres et chiffres"></label>
          <label class="f">Secret key<input class="in mono" name="sk" type="password" placeholder="laisser vide pour la générer"></label>
          <div class="hint">Utile pour reprendre les clés d'une application existante sans la reconfigurer.</div>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="btn mini" id="kcancel">Annuler</button><button type="button" class="btnp mini" id="kgo">Créer la clé</button></div>
      </form>
      <div id="kres"></div>
      ${u.keys.length ? u.keys.map((k) => `<div class="keyrow"><span class="mono">${esc(k.access_key)}</span><span class="acts">
        <button class="btn mini" data-kshow="${esc(k.access_key)}" ${dis}>Afficher SK</button>
        <button class="btn mini" data-kdel="${esc(k.access_key)}" ${dis} style="color:var(--red-t)">Révoquer</button></span></div>`).join("") : `<div class="sub">Aucune clé : l'utilisateur ne peut pas se connecter.</div>`}</div>
    <form class="dform" id="ue" onsubmit="return false"><div class="lbl">Profil</div>
      <label class="f">Nom affiché<input class="in" name="name" value="${esc(u.name)}"></label>
      <div class="g2"><label class="f">E-mail<input class="in" name="email" type="email" value="${esc(u.email)}"></label>
      <label class="f">Buckets max<input class="in" name="mb" type="number" min="0" value="${esc(u.max_buckets ?? "")}"></label></div>
      <button class="btn" id="uesave" ${dis}>Enregistrer le profil</button><div id="ueres"></div></form>
    <form class="dform" id="uq" onsubmit="return false"><div class="lbl">Quota de l'utilisateur</div>${quotaForm(u.user_quota, "")}
      <button class="btn" id="uqsave" ${dis}>Appliquer le quota</button><div id="uqres"></div></form>
    <div class="dform"><div class="lbl">Accès</div>
      <button class="btn" id="usus" ${dis}>${u.suspended ? "Réactiver l'utilisateur" : "Suspendre l'utilisateur"}</button>
      <div class="sub" style="font-size:13px">${u.suspended ? "Ses clés refonctionneront immédiatement." : "Ses clés sont refusées tant qu'il est suspendu ; ses données restent intactes."}</div></div>
    <div class="dzone"><div><strong>Supprimer l'utilisateur</strong><div class="sub" style="font-size:13px">Et, si coché, tous ses buckets et objets.</div></div>
      <button class="btn plain mini dzbtn" ${dis} style="color:var(--red-t);border-color:var(--red-line)">Supprimer…</button></div>`);
  const kf = $("#kform", d);
  let km = "gen";
  $("#knew", d).onclick = () => { kf.hidden = false; $("#knew", d).hidden = true; };
  $("#kcancel", d).onclick = () => { kf.hidden = true; $("#knew", d).hidden = false; };
  $$("[data-km]", d).forEach((b) => (b.onclick = () => { km = b.dataset.km; $$("[data-km]", d).forEach((x) => x.classList.toggle("on", x === b)); $("#kown", d).hidden = km !== "own"; }));
  $("#kgo", d).onclick = async () => {
    const body = km === "own" ? { access_key: kf.ak.value.trim(), secret_key: kf.sk.value.trim() } : {};
    try { const k = await post(`/api/rgw/users/${encodeURIComponent(u.uid)}/keys`, body); kf.hidden = true; $("#kres", d).innerHTML = secretBox(k); wireCopy(d); }
    catch (e) { $("#kres", d).innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
  };
  $$("[data-kshow]", d).forEach((b) => (b.onclick = async () => {
    if (!confirm(`Afficher la clé secrète de ${b.dataset.kshow} ? L'affichage est consigné dans le journal d'audit.`)) return;
    try { const k = await api(`/api/rgw/users/${encodeURIComponent(u.uid)}/keys/${encodeURIComponent(b.dataset.kshow)}/secret`); $("#kres", d).innerHTML = secretBox(k, true); wireCopy(d); }
    catch (e) { $("#kres", d).innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
  }));
  $("#uesave", d).onclick = async () => {
    const f = $("#ue", d);
    try {
      await api(`/api/rgw/users/${encodeURIComponent(u.uid)}`, { method: "PUT", body: JSON.stringify({ name: f.name.value, email: f.email.value, max_buckets: f.mb.value ? +f.mb.value : null }) });
      $("#ueres", d).innerHTML = `<div class="okbox">Profil enregistré.</div>`; route(true);
    } catch (e) { $("#ueres", d).innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
  };
  $$("[data-kdel]", d).forEach((b) => (b.onclick = async () => {
    if (!confirm(`Révoquer la clé ${b.dataset.kdel} ? Les applications qui l'utilisent perdront l'accès immédiatement.`)) return;
    try { await api(`/api/rgw/users/${encodeURIComponent(u.uid)}/keys/${encodeURIComponent(b.dataset.kdel)}`, { method: "DELETE" }); b.parentElement.remove(); route(true); }
    catch (e) { $("#kres", d).innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
  }));
  $("#uqsave", d).onclick = async () => {
    const f = $("#uq", d);
    try {
      await api(`/api/rgw/users/${encodeURIComponent(u.uid)}/quota`, { method: "PUT", body: JSON.stringify({ type: "user", enabled: f.en.checked, max_size: f.size.value, max_objects: f.obj.value ? +f.obj.value : null }) });
      $("#uqres", d).innerHTML = `<div class="okbox">Quota appliqué.</div>`; route(true);
    } catch (e) { $("#uqres", d).innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
  };
  $("#usus", d).onclick = async () => {
    if (!u.suspended && !confirm(`Suspendre ${u.uid} ? Ses applications perdront l'accès S3.`)) return;
    await post(`/api/rgw/users/${encodeURIComponent(u.uid)}/suspend`, { value: !u.suspended }); d.close(); route(true);
  };
  typedDelete(d, u.uid, "Supprimer", (c, purge) => api(`/api/rgw/users/${encodeURIComponent(u.uid)}?${new URLSearchParams({ confirm: c, purge })}`, { method: "DELETE" }));
}

function rgwBucketDrawer(b, canWrite, users = []) {
  const dis = canWrite ? "" : "disabled";
  const d = drawer(esc(b.name), `
    <dl class="kv"><dt>Propriétaire</dt><dd>${esc(b.owner)}</dd><dt>Pool</dt><dd class="mono">${esc(b.pool || "—")}</dd>
      <dt>Contenu</dt><dd>${fmtBytes(b.size)} · ${fmtNum(b.objects)} objets</dd><dt>Shards d'index</dt><dd>${esc(b.shards ?? "—")}</dd>
      <dt>Créé</dt><dd>${esc(String(b.created || "—").slice(0, 19).replace("T", " "))}</dd></dl>
    <form class="dform" id="bo" onsubmit="return false"><div class="lbl">Propriétaire</div>
      <div class="cp"><select class="in" name="uid">${users.map((u) => `<option ${u.uid === b.owner ? "selected" : ""}>${esc(u.uid)}</option>`).join("")}</select>
      <button class="btn" id="bosave" ${dis}>Transférer</button></div>
      <div class="hint">Les clés du nouveau propriétaire donnent accès au bucket. Les droits (ACL) des objets existants ne sont pas réécrits.</div><div id="bores"></div></form>
    <form class="dform" id="bq" onsubmit="return false"><div class="lbl">Quota du bucket</div>${quotaForm(b.quota, "")}
      <button class="btn" id="bqsave" ${dis}>Appliquer le quota</button><div id="bqres"></div></form>
    <div class="dzone"><div><strong>Supprimer le bucket</strong><div class="sub" style="font-size:13px">Avec ses ${fmtNum(b.objects)} objets si coché.</div></div>
      <button class="btn plain mini dzbtn" ${dis} style="color:var(--red-t);border-color:var(--red-line)">Supprimer…</button></div>`);
  $("#bosave", d).onclick = async () => {
    const uid = $("#bo", d).uid.value;
    if (uid === b.owner) return;
    if (!confirm(`Transférer ${b.name} de ${b.owner} à ${uid} ?`)) return;
    try { await api(`/api/rgw/buckets/${encodeURIComponent(b.name)}/owner`, { method: "PUT", body: JSON.stringify({ uid, bucket_id: b.id || "" }) }); d.close(); route(true); }
    catch (e) { $("#bores", d).innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
  };
  $("#bqsave", d).onclick = async () => {
    const f = $("#bq", d);
    try {
      await api(`/api/rgw/buckets/${encodeURIComponent(b.name)}/quota`, { method: "PUT", body: JSON.stringify({ owner: b.owner, enabled: f.en.checked, max_size: f.size.value, max_objects: f.obj.value ? +f.obj.value : null }) });
      $("#bqres", d).innerHTML = `<div class="okbox">Quota appliqué.</div>`; route(true);
    } catch (e) { $("#bqres", d).innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
  };
  typedDelete(d, b.name, "Supprimer", (c, purge) => api(`/api/rgw/buckets/${encodeURIComponent(b.name)}?${new URLSearchParams({ confirm: c, purge })}`, { method: "DELETE" }));
}

function rgwNewBucket(users) {
  const d = drawer("Nouveau bucket", `
    <form class="dform" id="nb" onsubmit="return false" autocomplete="off">
      <label class="f">Nom<input class="in mono" name="name" placeholder="nextcloud-data" required><span class="hint">3 à 63 caractères : minuscules, chiffres, points, tirets. Unique sur toute la gateway.</span></label>
      <label class="f">Propriétaire<select class="in" name="owner">${users.filter((u) => !u.suspended).map((u) => `<option value="${esc(u.uid)}">${esc(u.uid)}${u.name && u.name !== u.uid ? " · " + esc(u.name) : ""}</option>`).join("")}</select></label>
      <label class="check"><input type="checkbox" name="versioning">Activer le versioning <span class="hint">(garde les anciennes versions des objets)</span></label>
      <div class="hint">Ceph Assist crée le bucket au nom du propriétaire avec une clé temporaire, supprimée aussitôt : le bucket et ses droits lui appartiennent.</div>
      <div id="nbres"></div>
      <button class="btnp" id="nbgo">Créer le bucket</button></form>`);
  const f = $("#nb", d);
  $("#nbgo", d).onclick = async () => {
    $("#nbgo", d).disabled = true;
    try { await post("/api/rgw/buckets", { name: f.name.value.trim(), owner: f.owner.value, versioning: f.versioning.checked }); d.close(); route(true); }
    catch (e) { $("#nbres", d).innerHTML = `<div class="errbox">${esc(e.message)}</div>`; $("#nbgo", d).disabled = false; }
  };
  f.name.focus();
}

function rgwNewUser() {
  const d = drawer("Nouvel utilisateur S3", `
    <form class="dform" id="nu" onsubmit="return false" autocomplete="off">
      <label class="f">Identifiant<input class="in mono" name="uid" placeholder="nextcloud" required><span class="hint">Lettres, chiffres, _ . @ $ -</span></label>
      <label class="f">Nom affiché<input class="in" name="name" placeholder="Nextcloud production" required></label>
      <div class="g2"><label class="f">E-mail<input class="in" name="email" type="email" placeholder="facultatif"></label>
      <label class="f">Buckets max<input class="in" name="max_buckets" type="number" min="0" placeholder="1000"></label></div>
      <div id="nures"></div>
      <button class="btnp" id="nugo">Créer l'utilisateur et sa clé</button></form>`);
  const f = $("#nu", d);
  $("#nugo", d).onclick = async () => {
    try {
      const r = await post("/api/rgw/users", { uid: f.uid.value.trim(), name: f.name.value, email: f.email.value, max_buckets: f.max_buckets.value ? +f.max_buckets.value : null });
      f.innerHTML = `<div class="okbox">Utilisateur <strong>${esc(r.uid)}</strong> créé.</div>${r.keys.length ? secretBox(r.keys[0]) : ""}
        <button type="button" class="btn" id="nudone">J'ai copié la clé</button>`;
      wireCopy(d); $("#nudone", d).onclick = () => { d.close(); route(true); };
    } catch (e) { $("#nures", d).innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
  };
  f.uid.focus();
}

/* ============ Tâches ============ */
const stLabel = { "en_cours": "En cours", "en_attente": "En attente de toi", "réussie": "Réussie", "échec": "Échec", "annulée": "Annulée", "interrompue": "Interrompue" };
const stChip = (s) => `<span class="chip ${s === "réussie" ? "" : s === "échec" || s === "interrompue" ? "chipw" : "chipo"}">${esc(stLabel[s] || s)}</span>`;
async function taches(id) {
  if (id) return tache(id);
  const js = await api("/api/jobs");
  view.innerHTML = `<div><h1>Tâches</h1><div class="sub">Historique des actions lancées sur ce cluster (les 50 dernières). Le journal d'audit complet est dans le volume Docker (audit.jsonl).</div></div>
  ${js.length ? `<div class="tablewrap"><table><thead><tr><th>Quand</th><th>Action</th><th>État</th><th>Dernière ligne</th></tr></thead><tbody>
  ${js.map((j) => `<tr><td>${new Date(j.created * 1000).toLocaleString("fr-FR")}</td><td><a href="#/taches/${esc(j.id)}">${esc(j.title)}</a>${j.simulated ? ` <span class="sub">· simulation</span>` : ""}</td>
    <td>${stChip(j.status)}</td><td class="mono sub" style="font-size:12px">${esc(j.last)}</td></tr>`).join("")}</tbody></table></div>`
  : `<div class="empty">Aucune tâche pour l'instant.</div>`}`;
  if (js.some((j) => j.status === "en_cours" || j.status === "en_attente")) poll = setTimeout(() => route(), 3000);
}

async function tache(id) {
  const j = await api(`/api/jobs/${encodeURIComponent(id)}`);
  const live = j.status === "en_cours" || j.status === "en_attente";
  const icon = { ok: "✓", "échec": "✗", en_cours: "▶", attente: "○", "annulée": "–" };
  const logEl = $("#jlog"); const atBottom = !logEl || logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 20;
  view.innerHTML = `
  <div class="row" style="align-items:center"><div><a href="#/taches">← Tâches</a><h1 style="margin-top:8px">${esc(j.title)}</h1>
    <div class="sub">${esc(j.cluster)} · ${new Date(j.created * 1000).toLocaleString("fr-FR")}${j.simulated ? " · simulation" : ""}</div></div>
    <div style="display:flex;gap:10px;align-items:center">${stChip(j.status)}${live ? `<button class="btn plain" id="jcancel" style="color:var(--red-t);border-color:var(--red-line)">Annuler</button>` : ""}</div></div>
  ${j.waiting ? `<section class="card" style="border-color:var(--orange);display:flex;flex-wrap:wrap;gap:14px;align-items:center;justify-content:space-between">
    <div><strong style="color:var(--orange-t)">À toi de jouer.</strong> ${esc(j.waiting)}</div><button class="btnp" id="jcont">Continuer</button></section>` : ""}
  <section class="card"><ol class="steplist">${j.steps.map((s, i) => `<li><span class="st-${esc(s.status)}"><strong>${icon[s.status] || "·"} ${i + 1}. ${esc(s.title)}</strong></span><code>${esc(s.cmd)}</code></li>`).join("")}</ol></section>
  <div class="lbl">Journal</div><div class="log" id="jlog">${j.log.map(esc).join("\n")}</div>`;
  const nl = $("#jlog"); if (atBottom) nl.scrollTop = nl.scrollHeight;
  const c = $("#jcancel"); if (c) c.onclick = async () => { if (confirm("Annuler la tâche ? L'étape en cours se termine, les étapes déjà faites ne sont pas défaites.")) { await post(`/api/jobs/${id}/cancel`); route(); } };
  const k = $("#jcont"); if (k) k.onclick = async () => { k.disabled = true; await post(`/api/jobs/${id}/continue`); route(); };
  if (live) poll = setTimeout(() => route(true), 2000);
  else refreshHeader();
}

/* ============ Clusters ============ */
async function clusters() {
  const { clusters: cl, active } = await api("/api/clusters");
  view.innerHTML = `
  <div><h1>Clusters Proxmox</h1><div class="sub">Ceph Assist passe par l'API Proxmox avec un jeton. Le secret reste dans le volume Docker de l'application et n'est jamais renvoyé au navigateur.</div></div>
  <div class="split">
    <aside class="side">
      <div class="lbl" style="padding:8px 16px">Clusters enregistrés</div>
      ${cl.map((c) => `<a class="it ${c.id === active ? "on" : ""}" href="#/clusters" data-show="${esc(c.id)}" style="text-decoration:none"><span>${esc(c.name)}${c.write ? " · écriture" : ""}</span><span class="dot ${c.id === active ? "ok" : "off"}"></span></a>`).join("")}
      <a class="it ${active === "demo" ? "on" : ""}" href="#/clusters" data-show="demo" style="text-decoration:none"><span>Démo (données fictives)</span><span class="dot ${active === "demo" ? "ok" : "off"}"></span></a>
      <div class="lbl" style="padding:18px 16px 8px">Ajouter</div>
      <a class="it" href="#/clusters" data-show="new" style="text-decoration:none"><span>+ Nouveau cluster</span></a>
    </aside>
    <div class="content" id="cpanel"></div>
  </div>`;
  const show = (id) => {
    $$("[data-show]").forEach((a) => a.classList.toggle("on", a.dataset.show === id));
    if (id === "new") return newForm();
    if (id === "demo") return demoPanel(active === "demo");
    savedPanel(cl.find((c) => c.id === id));
  };
  $$("[data-show]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); show(a.dataset.show); }));
  show(cl.length === 0 ? "new" : active);
}

function demoPanel(isActive) {
  $("#cpanel").innerHTML = `<section class="card" style="display:flex;flex-direction:column;gap:14px"><h2>Mode démo</h2>
    <div class="sub">Données fictives. Les actions sont simulées : pratique pour essayer les écrans sans risque.</div>
    <div>${isActive ? `<span class="chip chipo">Actif</span>` : `<button class="btnp" id="act">Utiliser le mode démo</button>`}</div></section>`;
  const b = $("#act"); if (b) b.onclick = () => activate("demo");
}

const ROLE_CMD = `pveum role add CephAssist -privs "Sys.Audit,Sys.Modify,Datastore.Audit,Datastore.Allocate"
pveum acl modify / --tokens 'root@pam!ceph-assist' --roles CephAssist`;

function savedPanel(c) {
  $("#cpanel").innerHTML = `<section class="card" style="display:flex;flex-direction:column;gap:18px">
    <div class="row" style="align-items:center"><h2>${esc(c.name)}</h2>${c.active ? `<span class="chip chipo">Actif</span>` : ""}</div>
    <dl class="kv"><dt>URL</dt><dd class="mono">${esc(c.url)}</dd><dt>Jeton</dt><dd class="mono">${esc(c.token_id)}</dd>
      <dt>Secret</dt><dd class="mono">${esc(c.secret_hint)}</dd><dt>Certificat TLS</dt><dd>${c.verify_ssl ? "vérifié" : "non vérifié (auto-signé accepté)"}</dd></dl>
    <div id="cres"></div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:flex-end">
      <button class="btn plain" id="del" style="color:var(--red-t);border-color:var(--red-line)">Supprimer</button>
      <button class="btn" id="tst">Tester la connexion</button>
      ${c.active ? "" : `<button class="btnp" id="act">Utiliser ce cluster</button>`}
    </div></section>
  <section class="card" style="display:flex;flex-direction:column;gap:14px;border-color:${c.write ? "var(--red)" : "var(--line)"}">
    <div class="row" style="align-items:center"><h2>Mode écriture</h2>${c.write ? `<span class="chip chipw">Activé</span>` : `<span class="chip">Désactivé</span>`}</div>
    <div class="sub">Activé, Ceph Assist peut modifier ce cluster : pools, OSD, flags, maintenance. Chaque action reste prévisualisée et confirmée, une seule tourne à la fois, et tout est consigné dans le journal d'audit.</div>
    <div id="perm" class="sub">Vérification des droits du jeton…</div>
    <details class="hint"><summary style="cursor:pointer;color:var(--orange-t)">Donner les droits d'écriture au jeton</summary>
      <pre class="codebox">${esc(ROLE_CMD.replace("root@pam!ceph-assist", c.token_id))}</pre></details>
    <div style="display:flex;justify-content:flex-end"><button class="${c.write ? "btn" : "btnp"}" id="wr">${c.write ? "Désactiver l'écriture" : "Activer l'écriture"}</button></div>
  </section>`;
  $("#tst").onclick = async () => { $("#cres").innerHTML = `<div class="sub">Test en cours…</div>`; showResult(await post(`/api/clusters/${c.id}/test`)); };
  $("#del").onclick = async () => {
    if (!confirm(`Supprimer le cluster « ${c.name} » de Ceph Assist ? (rien n'est modifié sur Proxmox)`)) return;
    await api(`/api/clusters/${c.id}`, { method: "DELETE" }); await refreshHeader(); route();
  };
  const a = $("#act"); if (a) a.onclick = () => activate(c.id);
  $("#wr").onclick = async () => {
    if (!c.write && !confirm(`Autoriser Ceph Assist à modifier le cluster « ${c.name} » ?`)) return;
    await post(`/api/clusters/${c.id}/write`, { enabled: !c.write }); await refreshHeader(); route();
  };
  api(`/api/clusters/${c.id}/permissions`).then((p) => {
    $("#perm").innerHTML = p.write_ok ? `<span class="good">● Le jeton a les droits d'écriture nécessaires.</span>`
      : `<span class="amber">● Droits manquants pour écrire : ${p.missing.map(esc).join(", ")}.</span> Les actions échoueront tant qu'ils ne sont pas donnés.`;
  }).catch((e) => ($("#perm").innerHTML = `<span class="amber">Droits non vérifiables : ${esc(e.message)}</span>`));
}

function showResult(r) {
  $("#cres").innerHTML = r.ok
    ? `<div class="okbox"><strong>Connexion réussie.</strong> Proxmox VE ${esc(r.pve_version)} · ${r.online}/${r.nodes.length} nœuds en ligne (${r.nodes.map(esc).join(", ")}) · Ceph : ${r.ceph ? esc(r.ceph) : "non installé"}</div>`
    : `<div class="errbox">${r.errors.map(esc).join("<br>")}</div>`;
}

function newForm() {
  $("#cpanel").innerHTML = `<form class="card" id="cf" style="display:flex;flex-direction:column;gap:16px" onsubmit="return false" autocomplete="off">
    <h2>Nouveau cluster</h2>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr))">
      <label class="f">Nom affiché<input class="in" name="name" placeholder="democenter" maxlength="40" required></label>
      <label class="f">URL de l'API<input class="in mono" name="url" placeholder="https://pve1.lan:8006" required><span class="hint">N'importe quel nœud du cluster, port 8006</span></label>
      <label class="f">ID du jeton<input class="in mono" name="token_id" placeholder="root@pam!ceph-assist" required><span class="hint">Format utilisateur@royaume!nom</span></label>
      <label class="f">Secret du jeton<input class="in mono" name="token_secret" type="password" placeholder="xxxxxxxx-xxxx-…" required></label>
    </div>
    <label class="check"><input type="checkbox" name="verify_ssl">Vérifier le certificat TLS <span class="hint">(laisser décoché pour un certificat auto-signé)</span></label>
    <details class="hint"><summary style="cursor:pointer;color:var(--orange-t)">Créer le jeton dans Proxmox</summary>
      <pre class="codebox">pveum user token add root@pam ceph-assist --privsep 1
pveum acl modify / --tokens 'root@pam!ceph-assist' --roles PVEAuditor</pre>
      PVEAuditor suffit pour la lecture. Pour l'écriture, voir le rôle CephAssist une fois le cluster enregistré.</details>
    <div id="cres"></div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:flex-end">
      <button type="button" class="btn" id="tst">Tester la connexion</button>
      <button type="button" class="btnp" id="sav">Enregistrer et utiliser</button>
    </div></form>`;
  const f = $("#cf");
  const body = () => ({ name: f.name.value, url: f.url.value, token_id: f.token_id.value, token_secret: f.token_secret.value, verify_ssl: f.verify_ssl.checked });
  $("#tst").onclick = async () => { $("#cres").innerHTML = `<div class="sub">Test en cours…</div>`; showResult(await post("/api/clusters/test", body())); };
  $("#sav").onclick = async () => {
    $("#cres").innerHTML = `<div class="sub">Connexion et enregistrement…</div>`;
    try { await post("/api/clusters", body()); await refreshHeader(); location.hash = "#/"; }
    catch (e) { $("#cres").innerHTML = `<div class="errbox">${esc(e.message)}</div>`; }
  };
}

async function activate(id) { await post(`/api/clusters/${id}/activate`); await refreshHeader(); api("/api/overview").then(setHealth).catch(() => {}); route(); }

async function refreshHeader() {
  window.INFO = await api("/api/info");
  const { clusters: cl, active } = await api("/api/clusters");
  const sel = $("#cluster-sel");
  sel.innerHTML = cl.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("") + `<option value="demo">Démo</option>`;
  sel.value = active;
  const m = $("#mode");
  if (INFO.mode === "demo") { m.innerHTML = `<span class="dot warn"></span>Démo · simulation`; m.className = "chip chipo"; }
  else if (INFO.write) { m.innerHTML = `<span class="dot err"></span>Écriture activée`; m.className = "chip chipw"; }
  else { m.innerHTML = `<span class="dot"></span>Lecture seule`; m.className = "chip"; }
  const b = $("#busy"); b.hidden = !INFO.busy; if (INFO.busy) b.href = `#/taches/${INFO.busy}`;
}

/* ============ routeur ============ */
const routes = { "": dashboard, deploiement: () => deploy(), disques: disks, pools, objet: rgw, calcul: () => calcView(), crush, maintenance, diagnostic, taches, clusters };
async function route(quiet) {
  clearTimeout(poll);
  const [key, arg] = location.hash.replace(/^#\/?/, "").split("/");
  if (!(key in routes)) return; // ancre interne (#nouveau)
  $$("#nav a, #nav-clusters").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#/" + key));
  $("#app").classList.remove("navopen");
  if (key !== "") $("#banner").hidden = true;
  if (quiet !== true) view.innerHTML = `<div class="empty">Chargement…</div>`;
  try { await routes[key](arg); } catch (e) { fail(e); }
}

/* ============ thème, navigation mobile, palette ⌘K ============ */
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem("ca-theme", t); } catch {}
  $$("[data-theme-set]").forEach((b) => b.classList.toggle("on", b.dataset.themeSet === t));
}
const PAL = [
  ["Vue d'ensemble", "#/", "écran"], ["Pools", "#/pools", "écran"], ["Objet S3", "#/objet", "écran"], ["CRUSH map", "#/crush", "écran"], ["Calculateur de capacité", "#/calcul", "écran"],
  ["Disques & OSD", "#/disques", "écran"], ["Maintenance", "#/maintenance", "écran"], ["Déploiement", "#/deploiement", "écran"],
  ["Diagnostic et conseils", "#/diagnostic", "écran"], ["Tâches", "#/taches", "écran"], ["Clusters & réglages", "#/clusters", "écran"],
  ["Créer un pool", () => { location.hash = "#/pools"; setTimeout(() => poolCreateDrawer(window._pools?.rules || ["replicated_rule"]), 400); }, "action"],
  ["Créer un utilisateur S3", () => { location.hash = "#/objet"; rgwTab = "users"; setTimeout(rgwNewUser, 500); }, "action"],
  ["Créer un bucket S3", () => { location.hash = "#/objet"; rgwTab = "buckets"; setTimeout(() => rgwNewBucket(window._rgwUsers || []), 600); }, "action"],
  ["Mettre un nœud en maintenance", "#/maintenance", "action"],
  ["Redémarrage progressif des OSD", "#/maintenance", "action"],
  ["Poser le flag noout", () => openAction("flag_set", { flag: "noout", value: true }), "action"],
  ["Retirer le flag noout", () => openAction("flag_set", { flag: "noout", value: false }), "action"],
  ["Basculer le thème clair / sombre", () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"), "réglage"],
];
function openPalette() {
  const d = $("#palette");
  d.innerHTML = `<input id="palq" placeholder="Rechercher un écran, un pool ou une action…" aria-label="Rechercher" autocomplete="off"><ul id="pall" role="listbox"></ul>`;
  let sel = 0, items = [];
  const extra = () => (window._pools?.ps || []).map((p) => [`Pool ${p.name}`, () => { location.hash = "#/pools"; setTimeout(() => poolDrawer(p, window._pools.rules), 400); }, "pool"]);
  const draw = () => {
    const q = $("#palq").value.trim().toLowerCase();
    items = [...PAL, ...extra()].filter(([l]) => !q || l.toLowerCase().includes(q)).slice(0, 30);
    sel = Math.min(sel, Math.max(0, items.length - 1));
    $("#pall").innerHTML = items.map(([l, , k], i) => `<li role="option" data-i="${i}" class="${i === sel ? "on" : ""}" aria-selected="${i === sel}">${esc(l)}<span class="k">${esc(k)}</span></li>`).join("") || `<li>Aucun résultat</li>`;
    $$("#pall li[data-i]").forEach((li) => (li.onclick = () => go(+li.dataset.i)));
  };
  const go = (i) => { const it = items[i]; if (!it) return; d.close(); typeof it[1] === "function" ? it[1]() : (location.hash = it[1]); };
  $("#palq").oninput = () => { sel = 0; draw(); };
  $("#palq").onkeydown = (e) => {
    if (e.key === "ArrowDown") { sel = Math.min(sel + 1, items.length - 1); draw(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
    else if (e.key === "Enter") { go(sel); e.preventDefault(); }
  };
  d.onclick = (e) => { if (e.target === d) d.close(); };
  draw(); d.showModal(); $("#palq").focus();
}

(async () => {
  setTheme(document.documentElement.dataset.theme || "light");
  $$("[data-theme-set]").forEach((b) => (b.onclick = () => setTheme(b.dataset.themeSet)));
  $("#menubtn").onclick = () => $("#app").classList.toggle("navopen");
  $("#searchbtn").onclick = openPalette;
  document.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if (!$("#palette").open) openPalette(); } });
  try { await refreshHeader(); } catch (e) { window.INFO = { cluster: "?" }; }
  api("/api/overview").then(setHealth).catch(() => {});
  $("#cluster-sel").onchange = (e) => activate(e.target.value).catch(fail);
  window.addEventListener("hashchange", () => route());
  route();
})();
