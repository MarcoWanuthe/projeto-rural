/* Robô de avisos do Painel Projeto Rural.
   Roda no GitHub Actions a cada 15 minutos (.github/workflows/avisos.yml), lê os dados no Firestore
   e manda notificações para os celulares cadastrados (Web Push).
   Segredos usados (ficam no GitHub, nunca neste arquivo): FIREBASE_SA (chave da conta de serviço)
   e VAPID_PRIVATE (chave privada das notificações). */

export const VAPID_PUBLIC = "BCQRe8FWbP0pXHbTg_UPFVwaYyH_ZTqO9Il9MgNAOxHCy4SwZQ-en7ARtXXsjGygQJ2lDgOVkbfqdzWHS3vPn1A";
const FUSO = "-03:00"; // Brasília (o Brasil não tem horário de verão desde 2019)
const PESSOAS = ["Marco", "Marina"];
const AVISOS_PADRAO = { ativo: true, horarios: ["08:00", "15:00", "18:40"] };
const MIN = 60e3;

/* ---------- datas ---------- */
export function agoraSP(ms = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { ms, data: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, dow: p.weekday };
}
const instante = (data, hm) => Date.parse(`${data}T${hm}:00${FUSO}`);
const somaDias = (data, k) => new Date(Date.parse(`${data}T12:00:00${FUSO}`) + k * 864e5).toISOString().slice(0, 10);
export const somaMes = (ym, k) => { let [y, m] = ym.split("-").map(Number); m += k; y += Math.floor((m - 1) / 12); m = ((m - 1) % 12 + 12) % 12 + 1; return `${y}-${String(m).padStart(2, "0")}`; };
const mesesEntre = (a, b) => { const [ya, ma] = a.split("-").map(Number), [yb, mb] = b.split("-").map(Number); return (yb - ya) * 12 + (mb - ma); };
const diasNoMes = ym => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const diasAte = (de, ate) => Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 864e5);
const brl = n => (Number(n) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const brl2 = n => (Number(n) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dm = d => d.slice(8, 10) + "/" + d.slice(5, 7);
const soma = a => a.reduce((x, y) => x + (Number(y) || 0), 0);

/* ---------- mesmas contas da plataforma (index.html) ---------- */
const ativaNoMes = (f, m) => (f.ativa !== false || !!f.fim) && (!f.inicio || f.inicio <= m) && (!f.fim || f.fim >= m);
function valorFixa(f, m) { const rj = (f.reajustes || []).filter(r => r.desde && r.desde <= m).sort((a, b) => a.desde < b.desde ? -1 : 1).pop(); return Number(rj ? rj.valor : f.valor) || 0; }
function planNoMes(x, m) { if (!x.mesInicio) return 0; const i = mesesEntre(x.mesInicio, m); return i >= 0 && i < (Number(x.parcelas) || 1) ? i + 1 : 0; }
export function mesFatura(c, data) {
  const ym = data.slice(0, 7), d = Number(data.slice(8, 10)) || 1, fech = Number(c.fechamento) || 1, venc = Number(c.vencimento) || 10;
  const mesFech = d >= fech ? somaMes(ym, 1) : ym;
  return venc > fech ? mesFech : somaMes(mesFech, 1);
}
export function faturaDe(D, c, mf) {
  let total = 0; const compras = [];
  D.lanc.filter(l => l.cartaoId === c.id && l.tipo === "despesa").forEach(l => {
    const n = Math.max(1, Number(l.parcelas) || 1), i = mesesEntre(mesFatura(c, l.data), mf);
    if (i >= 0 && i < n) { const v = Math.round((Number(l.valor) || 0) / n * 100) / 100; total += v; compras.push(v); }
  });
  if (Number(c.saldoInicial) > 0 && c.mesSaldo === mf) total += Number(c.saldoInicial);
  return { total: Math.round(total * 100) / 100, compras };
}
export function faturaAberta(D, c, hoje) {
  const atual = hoje.slice(0, 7), fA = faturaDe(D, c, atual), pagaA = D.lanc.some(l => l.faturaCartao === c.id && l.mes === atual);
  const mf = fA.total > 0 && !pagaA ? atual : mesFatura(c, hoje);
  const f = mf === atual ? fA : faturaDe(D, c, mf);
  const fech = Number(c.fechamento) || 1, venc = Number(c.vencimento) || 10, mFech = venc > fech ? mf : somaMes(mf, -1);
  return { mes: mf, total: f.total, fechaEm: `${mFech}-${String(Math.min(28, fech)).padStart(2, "0")}`, venceEm: `${mf}-${String(Math.min(28, venc)).padStart(2, "0")}`, paga: D.lanc.some(l => l.faturaCartao === c.id && l.mes === mf) };
}
export function itensMes(D, p, m) {
  const out = [];
  D.fixas.filter(f => f.pessoa === p && ativaNoMes(f, m)).forEach(f => out.push({ kind: "fixa", id: f.id, tipo: f.tipo, descricao: f.descricao, valor: valorFixa(f, m), dia: f.dia || null }));
  D.plan.filter(x => x.pessoa === p).forEach(x => { const n = planNoMes(x, m); if (n) out.push({ kind: "plan", id: x.id, tipo: x.tipo, descricao: x.descricao + ((Number(x.parcelas) || 1) > 1 ? ` ${n}/${x.parcelas}` : ""), valor: Number(x.valor) || 0, dia: x.dia || null }); });
  D.cartoes.filter(c => c.pessoa === p && (!c.inicio || c.inicio <= m)).forEach(c => { const f = faturaDe(D, c, m); if (f.total > 0) out.push({ kind: "fatura", id: c.id, tipo: "despesa", descricao: `Fatura ${c.nome}`, valor: f.total, dia: Number(c.vencimento) || null }); });
  out.forEach(it => { it.lanc = D.lanc.find(l => l.mes === m && (it.kind === "fixa" ? l.fixaId === it.id : it.kind === "fatura" ? l.faturaCartao === it.id : l.planId === it.id)); });
  return out;
}
export function resumo(D, p, m) {
  const itens = itensMes(D, p, m), usados = new Set(itens.filter(i => i.lanc).map(i => i.lanc.id));
  const doMes = D.lanc.filter(l => l.pessoa === p && l.mes === m && !usados.has(l.id));
  const vari = doMes.filter(l => !l.cartaoId), cart = doMes.filter(l => l.cartaoId && l.tipo === "despesa");
  const val = it => Number(it.lanc ? it.lanc.valor : it.valor) || 0;
  const recI = soma(itens.filter(i => i.tipo === "receita").map(val)), despI = soma(itens.filter(i => i.tipo === "despesa").map(val));
  const recV = soma(vari.filter(l => l.tipo === "receita").map(l => l.valor)), despV = soma(vari.filter(l => l.tipo === "despesa").map(l => l.valor));
  const porCatV = {};
  [...vari.filter(l => l.tipo === "despesa"), ...cart].forEach(l => { porCatV[l.categoria] = (porCatV[l.categoria] || 0) + (Number(l.valor) || 0); });
  return { itens, renda: recI + recV, despI, despV, livre: recI + recV - despI - despV, porCatV };
}
// Dias seguidos com pelo menos um gasto anotado (contando até hoje, ou até ontem se hoje ainda está vazio).
export function sequencia(D, p, hoje) {
  const dias = new Set(D.lanc.filter(l => l.pessoa === p && !l.fixaId && !l.planId && !l.faturaCartao && l.data).map(l => l.data));
  let d = dias.has(hoje) ? hoje : somaDias(hoje, -1), n = 0;
  while (dias.has(d)) { n++; d = somaDias(d, -1); }
  return n;
}

/* ---------- textos (tom de treinador, com valores) ---------- */
function contexto(D, p, agora) {
  const hoje = agora.data, m = hoje.slice(0, 7), r = resumo(D, p, m);
  const resta = diasNoMes(m) - Number(hoje.slice(8)) + 1, porDia = r.livre > 0 ? r.livre / resta : 0;
  const doDia = d => D.lanc.filter(l => l.pessoa === p && l.data === d && !l.fixaId && !l.planId && !l.faturaCartao && l.tipo === "despesa");
  const ontem = doDia(somaDias(hoje, -1)), hj = doDia(hoje);
  const cartoes = D.cartoes.filter(c => c.pessoa === p && c.ativo !== false).map(c => ({ c, f: faturaAberta(D, c, hoje) }));
  const maiorFat = cartoes.filter(x => !x.f.paga).sort((a, b) => b.f.total - a.f.total)[0];
  return { hoje, m, r, porDia, ontem, hj, cartoes, maiorFat, seq: sequencia(D, p, hoje) };
}
const livreTxt = x => x.r.livre <= 0 ? `O mês está no vermelho (${brl(x.r.livre)}): só o essencial.` : `Livre: ${brl2(x.porDia)} por dia.`;
export function textoLembrete(D, p, agora, idx) {
  const x = contexto(D, p, agora);
  const fat = x.maiorFat && x.maiorFat.f.total > 0 ? ` Fatura ${x.maiorFat.c.nome}: ${brl(x.maiorFat.f.total)}.` : "";
  if (idx === 0) return { title: `⏰ Bom dia, ${p}!`, body: `${x.ontem.length ? `Ontem: ${x.ontem.length} gasto(s), ${brl2(soma(x.ontem.map(l => l.valor)))}.` : "Ontem ficou sem anotação. Lança agora o que lembrar."} ${livreTxt(x)}${fat}`, tag: `lembrete-${p}` };
  if (idx === 1) return { title: `⏰ ${p}, anota agora`, body: `Já gastou algo hoje? Fala no app, leva 10 segundos. ${x.hj.length ? `Hoje: ${x.hj.length} anotado(s), ${brl2(soma(x.hj.map(l => l.valor)))}.` : "Hoje ainda está em branco."} ${livreTxt(x)}`, tag: `lembrete-${p}` };
  return { title: `🏁 Fechamento do dia, ${p}`, body: `${x.hj.length ? `Hoje: ${x.hj.length} gasto(s), ${brl2(soma(x.hj.map(l => l.valor)))}.` : "Hoje está em branco."} Faltou mercado, Uber, lanche? Lança agora.${x.seq ? ` 🔥 ${x.seq} dia(s) seguidos.` : ""}`, tag: `lembrete-${p}` };
}
const DICAS = [
  x => { const top = Object.entries(x.r.porCatV).sort((a, b) => b[1] - a[1])[0]; return top ? `${top[0]} levou ${brl(top[1])} este mês. Antes de cada compra nessa categoria, pergunte: preciso ou quero?` : "Anote tudo por uma semana, até o cafezinho. O que não é anotado some do controle."; },
  x => x.maiorFat ? `Cartão é dinheiro de amanhã. A fatura ${x.maiorFat.c.nome} já está em ${brl(x.maiorFat.f.total)}. Compra nova? Só se couber no salário deste mês.` : "Prefira Pix ou débito no dia a dia: o dinheiro sai na hora e você sente o gasto.",
  () => "Comissão é bônus, não salário. Quando cair, primeiro quite o cartão, depois guarde pelo menos 10%.",
  () => "Parcelado sem juros ainda é dívida. Some todas as parcelas que já caem no mês que vem antes de parcelar mais uma.",
  () => "Faça o mercado com lista e um valor máximo. Mercado sem lista custa em média bem mais.",
  () => "Guarde primeiro, gaste depois: no dia do salário, separe o da reserva antes de pagar qualquer coisa.",
  x => `Seu ritmo para fechar o mês no azul: ${brl2(x.porDia)} por dia. Passou disso hoje? Compense amanhã.`
];
export function textoDica(D, p, agora) {
  const x = contexto(D, p, agora), semana = Math.floor(Date.parse(agora.data) / (7 * 864e5));
  return { title: "💡 Dica da semana", body: DICAS[semana % DICAS.length](x), tag: `dica-${p}` };
}

/* ---------- decide o que mandar nesta passagem ---------- */
export function planejar(D, cfg, agora, ultimaMs) {
  const env = [], marcar = {}, ja = k => cfg.enviados && cfg.enviados[k];
  const add = (p, msg, key) => { if (key && (ja(key) || marcar[key])) return; env.push({ pessoa: p, ...msg }); if (key) marcar[key] = agora.data; };
  const hm = agora.hm, dia = agora.data, m = dia.slice(0, 7), dH = Number(dia.slice(8));
  const acordado = hm >= "07:00" && hm < "22:00";
  if (cfg.teste && cfg.teste.pessoa) add(cfg.teste.pessoa, { title: "✅ Avisos funcionando", body: `Tudo certo, ${cfg.teste.pessoa}! É assim que os lembretes vão chegar.`, tag: "teste", ir: "financas" });
  for (const p of PESSOAS) {
    const av = { ...AVISOS_PADRAO, ...((cfg.avisos || {})[p] || {}) };
    if (!av.ativo) continue;
    // 1) Lembretes nos horários escolhidos (também pega um horário perdido há até 90 minutos).
    [...av.horarios].sort().forEach((h, i) => { const t = instante(dia, h); if (t > ultimaMs && t <= agora.ms && agora.ms - t < 180 * MIN) add(p, { ...textoLembrete(D, p, agora, i), ir: "financas" }, `lem:${p}:${dia}:${h}`); });
    if (!acordado) continue;
    const x = contexto(D, p, agora);
    // 2) Uma vez por dia, a partir das 09:00: contas e faturas vencendo, sequência, dica de segunda.
    if (hm >= "09:00") {
      const contas = x.r.itens.filter(i => i.tipo === "despesa" && !i.lanc && i.kind !== "fatura" && i.dia).map(i => ({ i, d: i.dia - dH })).filter(o => o.d === 2 || o.d === 0 || (o.d < 0 && o.d >= -5));
      if (contas.length) add(p, { title: "⚠️ Contas vencendo", body: contas.map(o => `${o.i.descricao} ${brl2(o.i.valor)} ${o.d === 0 ? "vence HOJE" : o.d > 0 ? `vence em ${o.d} dias` : `ATRASADA ${-o.d} dia(s)`}`).join(" · ") + ". Pagou? Marca Paguei no app.", tag: `contas-${p}`, ir: "financas" }, `contas:${p}:${dia}`);
      x.cartoes.forEach(({ c, f }) => {
        if (f.paga || !(f.total > 0)) return;
        const dv = diasAte(dia, f.venceEm), df = diasAte(dia, f.fechaEm);
        if (dv === 3 || dv === 1 || dv === 0) add(p, { title: `💳 Fatura ${c.nome} ${dv === 0 ? "vence HOJE" : `vence em ${dv} dia(s)`}`, body: `${brl2(f.total)} até ${dm(f.venceEm)}. Dinheiro separado? Atrasar fatura é o juro mais caro que existe.`, tag: `fatven-${c.id}`, ir: "financas" }, `fatven:${c.id}:${f.mes}:${dv}`);
        else if (df >= 0 && df <= 3) add(p, { title: `💳 ${c.nome} fecha ${df === 0 ? "hoje" : `em ${df} dia(s)`}`, body: `A fatura está em ${brl2(f.total)}. O que comprar depois do fechamento só vence no outro mês, mas continua sendo seu dinheiro. Segura!`, tag: `fatfech-${c.id}`, ir: "financas" }, `fatfech:${c.id}:${f.mes}`);
      });
      if ([3, 7, 14, 21, 30, 45, 60, 90, 120, 180, 365].includes(x.seq)) add(p, { title: `🔥 ${x.seq} dias seguidos anotando!`, body: x.seq >= 30 ? "Isso já é hábito. Você está no controle do seu dinheiro. Não quebra a corrente!" : "Disciplina é isso. Amanhã tem mais: não quebra a corrente!", tag: `seq-${p}`, ir: "financas" }, `seq:${p}:${x.seq}:${dia}`);
      if (agora.dow === "Mon") add(p, { ...textoDica(D, p, agora), ir: "financas" }, `dica:${p}:${dia}`);
    }
    // 3) A qualquer hora do dia (07h–22h): limite da categoria, fatura crescendo e plano do pagamento.
    Object.entries((cfg.orcamentos || {})[p] || {}).forEach(([cat, lim]) => {
      lim = Number(lim) || 0; if (!lim) return;
      const g = x.r.porCatV[cat] || 0, pct = g / lim * 100, resta = diasNoMes(m) - dH;
      if (pct >= 100) add(p, { title: `🚨 Estourou: ${cat}`, body: `${brl(g)} de ${brl(lim)}. A partir de agora, só o essencial nessa categoria até o fim do mês.`, tag: `lim-${p}-${cat}`, ir: "financas" }, `lim:${p}:${m}:${cat}:100`);
      else if (pct >= 80) add(p, { title: `⚠️ ${cat}: ${Math.floor(pct)}% do limite`, body: `${brl(g)} de ${brl(lim)} e ainda faltam ${resta} dias. Segura!`, tag: `lim-${p}-${cat}`, ir: "financas" }, `lim:${p}:${m}:${cat}:80`);
    });
    x.cartoes.forEach(({ c, f }) => {
      if (f.paga || !(f.total > 0)) return;
      const lim = Number(c.limite) || 0;
      if (lim) { const nivel = [100, 90, 75, 50].find(n => f.total / lim * 100 >= n); if (nivel) add(p, { title: `💳 ${c.nome}: ${nivel}% do limite`, body: `A fatura de ${dm(f.venceEm)} já está em ${brl2(f.total)} (limite ${brl(lim)}). ${nivel >= 90 ? "Pare de usar este cartão até o vencimento." : "Antes de passar o cartão de novo, pense duas vezes."}`, tag: `fatcres-${c.id}`, ir: "financas" }, `fatcres:${c.id}:${f.mes}:${nivel}`); }
      else { const deg = Math.floor(f.total / 500); if (deg >= 1) add(p, { title: `💳 Fatura ${c.nome} em ${brl(f.total)}`, body: `Vence ${dm(f.venceEm)}. Cada compra nova aumenta a conta do mês que vem. Cabe no salário?`, tag: `fatcres-${c.id}`, ir: "financas" }, `fatcres:${c.id}:${f.mes}:${deg}`); }
    });
    D.lanc.filter(l => l.pessoa === p && l.tipo === "receita" && (l.data === dia || l.criadoEm === dia) && Number(l.valor) > 0).forEach(l => {
      const pend = x.r.itens.filter(i => i.tipo === "despesa" && !i.lanc);
      const contas = soma(pend.filter(i => i.kind !== "fatura").map(i => i.valor)), fats = soma(pend.filter(i => i.kind === "fatura").map(i => i.valor));
      add(p, { title: `💰 Entrou ${brl2(l.valor)}`, body: x.r.livre < 0 ? `Não cobre tudo: faltam ${brl2(-x.r.livre)} no mês. Pague primeiro o cartão e corte o que puder.` : `Plano: separe já ${brl2(contas + fats)} (contas ${brl(contas)} + faturas ${brl(fats)}). Livre no mês: ${brl2(x.r.livre)}. Guarde pelo menos ${brl(x.r.livre * 0.1)}.`, tag: `rec-${l.id}`, ir: "financas" }, `rec:${l.id}`);
    });
  }
  return { env, marcar };
}

/* ---------- execução ---------- */
export async function executar({ fs, enviar, agoraMs = Date.now(), log = console.log }) {
  const agora = agoraSP(agoraMs);
  const conf = id => fs.collection("config").doc(id).get().then(d => (d.exists ? d.data() : {}));
  const [robo, avisos, fin] = await Promise.all([conf("robo"), conf("avisos"), conf("financas")]);
  const ultimaMs = robo.ultimaExec ? Date.parse(robo.ultimaExec) : agoraMs - 20 * MIN;
  const cfg = { enviados: robo.enviados || {}, teste: robo.teste || null, avisos, orcamentos: (fin && fin.orcamentos) || {} };
  // Leitura completa só quando há algo a fazer: um lembrete no período, um teste, ou a cada meia hora.
  const temLembrete = PESSOAS.some(p => ({ ...AVISOS_PADRAO, ...(avisos[p] || {}) }).horarios.some(h => { const t = instante(agora.data, h); return t > ultimaMs && t <= agoraMs; }));
  const meiaHora = Math.floor(ultimaMs / (30 * MIN)) !== Math.floor(agoraMs / (30 * MIN));
  let D = { fixas: [], plan: [], cartoes: [], lanc: [] };
  if (temLembrete || cfg.teste || meiaHora) {
    const lista = async (c, q) => (await (q ? q(fs.collection(c)) : fs.collection(c)).get()).docs.map(d => ({ id: d.id, ...d.data() }));
    const [fixas, plan, cartoes, lanc] = await Promise.all([lista("fin_fixas"), lista("fin_plan"), lista("fin_cartoes"), lista("fin_lanc", c => c.where("mes", ">=", somaMes(agora.data.slice(0, 7), -13)))]);
    D = { fixas, plan, cartoes, lanc };
  }
  const { env, marcar } = planejar(D, cfg, agora, ultimaMs);
  let enviados = 0;
  if (env.length) {
    const subs = (await fs.collection("push_subs").get()).docs.map(d => ({ id: d.id, ...d.data() }));
    for (const msg of env) {
      const alvos = subs.filter(s => s.pessoa === msg.pessoa);
      for (const s of alvos) {
        const r = await enviar(s, { title: msg.title, body: msg.body, tag: msg.tag, ir: msg.ir });
        if (r === "expirada") { await fs.collection("push_subs").doc(s.id).delete(); log(`assinatura expirada removida (${s.pessoa})`); }
        else if (r === "ok") enviados++;
      }
      log(`${msg.pessoa}: ${msg.title} → ${alvos.length} aparelho(s)`);
    }
  }
  // Guarda o que já foi enviado (para não repetir) e limpa marcas com mais de 45 dias.
  const limite = somaDias(agora.data, -45), novos = { ...cfg.enviados, ...marcar };
  Object.keys(novos).forEach(k => { if (novos[k] < limite) delete novos[k]; });
  await fs.collection("config").doc("robo").set({ ultimaExec: new Date(agoraMs).toISOString(), enviados: novos, teste: null, ultimaPassagem: { quando: `${agora.data} ${agora.hm}`, avisos: env.length, entregues: enviados } }, { merge: true });
  log(`${agora.data} ${agora.hm}: ${env.length} aviso(s), ${enviados} entrega(s).`);
  return { env, enviados };
}

async function principal() {
  const [{ initializeApp, cert }, { getFirestore }, webpushMod] = await Promise.all([import("firebase-admin/app"), import("firebase-admin/firestore"), import("web-push")]);
  const webpush = webpushMod.default || webpushMod;
  if (!process.env.FIREBASE_SA || !process.env.VAPID_PRIVATE) { console.error("Faltam os segredos FIREBASE_SA e/ou VAPID_PRIVATE no GitHub."); process.exit(1); }
  initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SA)) });
  // Limpa espaços, quebras de linha, aspas e "=" que costumam vir junto ao colar o segredo.
  const vapid = String(process.env.VAPID_PRIVATE).replace(/[\s"'=]/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  if (!/^[A-Za-z0-9_-]{43}$/.test(vapid)) { console.error(`O segredo VAPID_PRIVATE não parece a chave certa (tem ${vapid.length} caracteres; o certo são 43). Cole de novo o texto do VAPID_PRIVATE.txt.`); process.exit(1); }
  webpush.setVapidDetails("mailto:marcowanuthe.mw@gmail.com", VAPID_PUBLIC, vapid);
  const enviar = async (s, payload) => {
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify(payload), { TTL: 6 * 3600, urgency: "high" }); return "ok"; }
    catch (e) { if (e.statusCode === 404 || e.statusCode === 410) return "expirada"; console.error("falha no envio:", e.statusCode || "", e.body || e.message); return "erro"; }
  };
  await executar({ fs: getFirestore(), enviar });
}

if (process.argv[1] && process.argv[1].endsWith("robo-avisos.mjs") && !process.env.ROBO_TESTE) principal().catch(e => { console.error(e); process.exit(1); });
