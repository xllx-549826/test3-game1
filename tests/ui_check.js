/* UI 交互自动化检查：通过 CDP 点击页面并读取结果 */
"use strict";
const { spawn } = require("child_process");
const http = require("http");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const EDGE = process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const port = 9700 + Math.floor(Math.random() * 200);
const profile = os.tmpdir() + "/edgeprof" + port;
const BASE = pathToFileURL(path.join(__dirname, "..", "原型", "index.html")).href;

const proc = spawn(
  EDGE,
  ["--headless=new", "--disable-gpu", "--no-sandbox", "--remote-debugging-port=" + port, "--user-data-dir=" + profile, "about:blank"],
  { stdio: "ignore" }
);

function getJson(path) {
  return new Promise((res, rej) => {
    http.get({ host: "127.0.0.1", port, path }, (r) => {
      let d = "";
      r.on("data", (c) => (d += c));
      r.on("end", () => {
        try { res(JSON.parse(d)); } catch (e) { rej(e); }
      });
    }).on("error", rej);
  });
}

async function main() {
  let list = null;
  for (let i = 0; i < 60; i++) {
    try { list = await getJson("/json/list"); if (list && list.length) break; } catch (e) {}
    await new Promise((r) => setTimeout(r, 250));
  }
  const page = list.find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = {};
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending[m.id]) { pending[m.id](m); delete pending[m.id]; }
  };
  await new Promise((r) => (ws.onopen = r));
  const send = (method, params) => new Promise((res) => { const i = ++id; pending[i] = res; ws.send(JSON.stringify({ id: i, method, params })); });
  await send("Runtime.enable", {});

  async function evalJS(expr) {
    const out = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (out.result && out.result.exceptionDetails) return { error: JSON.stringify(out.result.exceptionDetails) };
    return out.result.result.value;
  }
  async function nav(url) {
    await send("Page.navigate", { url });
    await new Promise((r) => setTimeout(r, 1200));
  }
  const clickSq = (r, c) => `(()=>{const el=document.querySelector('.piece[data-r="${r}"][data-c="${c}"]')||document.querySelector('.hint[data-r="${r}"][data-c="${c}"]');if(!el)return 'no-el';el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));return el.className;})()`;
  const summary = `JSON.stringify({
    status: document.getElementById('statusText').textContent,
    turn: document.getElementById('turn').textContent,
    hist: [...document.querySelectorAll('#history li')].map(li=>li.textContent),
    pieces: [...document.querySelectorAll('.piece')].map(p=>({t:p.childNodes[0].textContent,c:p.className,r:p.dataset.r,c2:p.dataset.c,under:p.querySelector('.under')&&p.querySelector('.under').textContent,cd:p.querySelector('.cd')&&p.querySelector('.cd').textContent}))
  })`;

  const confirmClick = "(()=>{const b=document.querySelector('#askButtons button.primary');if(!b)return 'no-btn';b.click();return 'ok';})()";

  const clickUseSkill = "(()=>{const bs=Array.prototype.slice.call(document.querySelectorAll('.piece-menu button'));const b=bs.filter(function(x){return x.textContent==='使用技能';})[0];if(!b)return 'no-menu';b.click();return 'ok';})()";

  const cases = [];

  // A: 骥技能：选中(5,4) → 点友军(4,3) → 点目标(4,4)
  cases.push({
    name: "A 骥列阵",
    url: BASE + "?pos=5,4,N,r,ji;4,3,P,r;4,4,P,b;9,4,K,r;0,3,K,b",
    actions: [clickSq(5, 4), clickSq(4, 3), clickUseSkill, clickSq(4, 4), clickUseSkill],
    expr: summary,
  });

  // B: 黑方鸦叠子：黑鸦(0,1) 叠 黑卒(2,2)
  cases.push({
    name: "B 黑方鸦叠子",
    url: BASE + "?pos=0,1,N,b,ya;2,2,P,b;0,3,K,b;9,4,K,r&turn=b",
    actions: [clickSq(0, 1), clickSq(2, 2), clickUseSkill],
    expr: summary,
  });

  // C: 复活：死亡区有红川，点击复活→选择→点替换格(6,2)
  cases.push({
    name: "C 复活",
    url: BASE + "?pos=6,2,P,r;6,0,P,r;9,4,K,r;0,3,K,b;0,0,R,b&dead=r,chuan",
    actions: [
      `document.getElementById('reviveBtn').click()`,
      `(()=>{const b=document.querySelector('#askButtons button.primary');if(!b)return 'no-btn';b.click();return 'ok';})()`,
      clickSq(6, 2),
    ],
    expr: summary,
  });

  // D: 人机：红走一步后电脑应自动走
  cases.push({
    name: "D 人机自动走",
    url: BASE + "?autostart=1&ai=1&noplace=1",
    actions: [clickSq(6, 0), clickSq(5, 0)],
    wait: 1600,
    expr: `JSON.stringify({turn:document.getElementById('turn').textContent, hist:[...document.querySelectorAll('#history li')].map(li=>li.textContent), mode:document.getElementById('drawBtn').style.display})`,
  });

  cases.push({
    name: "E 鸦叠子强制行动",
    url: BASE + "?pos=5,4,N,r,ya;3,5,P,r;3,0,P,b;9,4,K,r;0,3,K,b",
    actions: [clickSq(5, 4), clickSq(3, 5), clickUseSkill, clickSq(3, 0), clickSq(4, 0), clickSq(3, 5), clickSq(1, 4)],
    expr: summary,
  });

  // F: 悔棋（双人需对方同意）
  cases.push({
    name: "F 悔棋",
    url: BASE + "?autostart=1&red=chuan:0&black=ji:0&noplace=1",
    actions: [
      clickSq(6, 0),
      clickSq(5, 0),
      "document.getElementById('undoBtn').click()",
      "(()=>{const b=document.querySelector('#askButtons button.primary');if(!b)return 'no-btn';b.click();return 'ok';})()",
    ],
    expr: "JSON.stringify({hist:[...document.querySelectorAll('#history li')].map(li=>li.textContent), turn:document.getElementById('turn').textContent, status:document.getElementById('statusText').textContent})",
  });

  // G: 双方不同的角色（红川、黑鸦）
  cases.push({
    name: "G 双方不同角色",
    url: BASE + "?autostart=1&red=chuan:0&black=ya:1&noplace=1",
    actions: [],
    expr: "JSON.stringify([...document.querySelectorAll('.piece.is-char')].map(p=>({t:p.childNodes[0].textContent,c:p.className,r:p.dataset.r,c2:p.dataset.c})))",
  });

  cases.push({
    name: "H 历史与上一步",
    url: BASE + "?autostart=1&noplace=1&move=6,0-5,0;3,0-4,0",
    actions: [],
    expr: "JSON.stringify({lastmove:[...document.querySelectorAll('.piece.lastmove')].map(p=>p.textContent+'@'+p.dataset.r+','+p.dataset.c), lastfrom:document.querySelectorAll('.hint.lastfrom').length, histNo:[...document.querySelectorAll('#history .hist-no')].map(n=>n.textContent), hist:[...document.querySelectorAll('#history li')].map(li=>li.textContent)})",
  });

  const results = [];
  for (const cs of cases) {
    await nav(cs.url);
    const log = [];
    for (const a of cs.actions) log.push(await evalJS(a));
    await new Promise((r) => setTimeout(r, cs.wait || 400));
    const out = await evalJS(cs.expr);
    results.push({ name: cs.name, clicks: log, result: out });
  }
  console.log(JSON.stringify(results, null, 2));
  ws.close();
  proc.kill();
  process.exit(0);
}

main().catch((e) => { console.error("ERR", e && e.stack); try { proc.kill(); } catch (x) {} process.exit(1); });
