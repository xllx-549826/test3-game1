/* 《test3》原型 · 界面逻辑（双方选人、摆盘、复活、悔棋、求和、人机）
 * ============================================================================
 * 【模块定位】
 *   浏览器端界面层：负责选人/摆盘/对局整套交互、DOM 渲染、以及人机 AI。
 *   规则与结算全部在 rules.js（window.XQ）里，本文件不实现任何象棋规则，
 *   只做三件事：把玩家操作翻译成 XQ 的 apply* 调用、把 XQ 返回的新局面画出来、
 *   把 AI 的选择也走同一条调用链。
 *
 * 【模块关系】
 *   index.html 先加载 rules.js（挂 window.XQ）再加载 ui.js；本文件是 IIFE，
 *   没有导出，所有函数/状态都封在闭包里，仅通过 DOM 事件与外部交互。
 *   rules.js 的 state 是唯一事实来源：UI 不直接改 board，只调用 apply* 拿新 state。
 *
 * 【层次（自上而下）】
 *   1) 全局状态（game / selected / legal / skillLegal / ...）——见下方“全局状态”区
 *   2) 选人面板：chosen[{key,slot}] → startGame
 *   3) 开局与摆盘：创建初始局面 / 把角色替换到同类基础棋子上
 *   4) 渲染 render()：每帧从 game.state 全量推导 DOM（棋子、提示、死亡区、记录）
 *   5) 交互 onPieceClick/routeTarget/onSkillTarget：选中 → 落点 → 技能选择
 *   6) 行动包装 doMove/doSkill/...：压悔棋栈 → 调 XQ → finishAction 统一收尾
 *   7) 人机 AI：generateActions → 快速评估 → 完整结算复核 → 周期性深搜
 *   8) 初始化 init()：绑定按钮、解析 URL 调试参数
 *
 * 【数据流】
 *   UI 选中棋子 → selected/legal/skillLegal 缓存 → 玩家点击落点
 *   → doMove/doSkill/... → XQ.apply* → res.state 替换 game.state
 *   → finishAction：重绘 + 终局/将军提示 + maybeAI（若轮到电脑）
 *   → 悔棋：undoStack 里存的是旧 state 对象（引用），XQ 的 state 只读，可安全回滚。
 *
 * 【人机 AI 概要】
 *   AI 执黑。候选 = 普通走法（排序截断）+ 技能 + 复活；先快速结算打分排序，
 *   再对靠前候选做完整结算复核（困难档额外模拟对手吃子应手），并周期性做一次
 *   更宽的深搜；AI_BUDGET 控制时间预算，异常时兜底随机走一步。
 *
 * 【调试参数（见 init 末尾）】
 *   ?pos= / turn= / dead= / sel=   —— 直接摆局面
 *   ?autostart=1&red=key:slot&black=key:slot&noplace=1 —— 跳过选人/摆盘
 *   ?move= / ling= / ya= / stackmove= / ji= / revive= —— 自动执行行动
 *   ?ai=1&level=easy|normal|hard —— 人机模式
 *   测试：node tests/test_rules.js（规则单测）、node tests/ui_check.js（CDP UI 检查）。
 * ============================================================================
 */
(function () {
  "use strict";

  var XQ = window.XQ;
  // 棋盘几何：与 board.png 的像素尺寸一一对应（宽 1036 × 高 1168；棋盘左上起点 190,160；
  // 相邻线距 92）。px() 把它换算成百分比，棋盘随窗口缩放时棋子/提示不会错位。
  var GEO = { W: 1036, H: 1168, ML: 190, MT: 160, CELL: 92 };
  // 中文坐标读法：路数从右往左（红方视角，九路在最左），线数从下往上 1~10。
  var CN = ["一", "二", "三", "四", "五", "六", "七", "八", "九"];
  // 选人卡上「替换某兵种」的文案（帅/士/相不可替换，因此不在此表）。
  var TYPE_NAME = { P: "兵/卒", C: "炮", R: "车", N: "马" };

  // ==========================================================================
  // 全局状态（模块级单例：同一时刻只有一局棋）
  //   game.state 是 rules.js 的局面对象（唯一事实来源）；其余都是 UI 交互的临时状态。
  // ==========================================================================
  var game = null;
  // 选中棋子与两套落点缓存：legal=普通走法，skillLegal=技能目标（都由 XQ 生成）。
  var selected = null;
  var legal = [];
  var skillLegal = [];
  // 骥「列阵」的两段式交互：jiCand=可选的斜邻友军，jiPick=已选友军，jiDest=友军的落点。
  var jiCand = [];
  var jiPick = null;
  var jiDest = [];
  // 复活交互：已选角色 + 它的可替换目标格；非空时棋盘上画红圈等待点选。
  var revivePick = null; // {charKey, targets:[{r,c}]}
  // 选人面板结果：双方已选角色 [{key, slot}]，slot 决定替换该兵种的哪个位置。
  var chosen = { r: [], b: [] };
  // 对局控制：over=终局标志；mode=local 双人 / ai 人机；aiLevel=easy|normal|hard；
  // aiBusy=AI 正在思考（期间锁住玩家操作，避免连点造成两方同时行动）。
  var over = false;
  var mode = "local"; // local | ai
  var aiLevel = "normal"; // easy | normal | hard
  var aiBusy = false;
  // 悔棋栈：每次行动前压入旧 state（最多保留 100 步）。
  var undoStack = [];
  // 摆盘阶段：placement=true 时棋盘只用于摆放角色；placeSel=面板里选中的角色；
  // pending=还没摆上场的角色（随时可取回）。
  var placement = false; // 摆盘阶段
  var placeSel = null; // {color,key,from}
  // 拖拽临时信息（跟随鼠标的 ghost、合法槽位）；非空表示正在拖拽。
  var dragInfo = null;
  var pending = { r: [], b: [] };
  // hintMode 是早期版本的提示层模式，现已不参与逻辑，仅保留声明。
  var hintMode = null; // null=菜单选择中 / normal / skill
  // 落点小菜单与青技能预览态：pieceMenu={r,c,items}；qingPreview 非空时表示
  // 青已“假吃”到目标格、等待选择退格方向；qingPick 在预览时抑制普通落点提示。
  var pieceMenu = null;
  var qingPick = null;
  var qingPreview = null;
  // 调试参数 noplace=1：跳过摆盘直接开局。
  var autoSkipPlace = false;

  // DOM 快捷方式；这里用到的 id 都在 index.html 中定义。
  var $ = function (id) {
    return document.getElementById(id);
  };

  // 棋盘坐标 → 容器内百分比位置（棋子、提示层统一用它定位，容器缩放自适应）。
  function px(r, c) {
    return {
      left: ((GEO.ML + c * GEO.CELL) / GEO.W) * 100 + "%",
      top: ((GEO.MT + r * GEO.CELL) / GEO.H) * 100 + "%",
    };
  }
  // 棋盘坐标 → 中文读法（走棋记录用），例如 (0,8) → “一路 第10线”。
  function coordText(r, c) {
    return CN[8 - c] + "路 第" + (10 - r) + "线";
  }
  // 落点列表里是否包含某格。
  function inList(list, r, c) {
    return list.some(function (m) {
      return m.r === r && m.c === c;
    });
  }

  // ==========================================================================
  // 一、选人面板：角色卡、双方各自选人、槽位
  // ==========================================================================
  // ---------------- 选人：槽位 ----------------
  // 每个兵种可替换的位置数量与中文路数；slot 序号与 rules.js 的 SLOTS 顺序一致。
  function slotLabels(type) {
    if (type === "P") return ["九路", "七路", "五路", "三路", "一路"];
    if (type === "C") return ["八路", "二路"];
    if (type === "R") return ["九路", "一路"];
    return ["八路", "二路"];
  }

  // 找该兵种第一个未被占用的槽位；返回 -1 表示该兵种的位置已用完。
  function freeSlot(color, type) {
    var used = {};
    chosen[color].forEach(function (it) {
      var t = XQ.CHAR_MAP[it.key].type;
      if (t === type && typeof it.slot === "number") used[it.slot] = true;
    });
    for (var i = 0; i < slotLabels(type).length; i++) if (!used[i]) return i;
    return -1;
  }

  // 构建左右两侧的角色卡：角色名/星级、技能名（点击弹简介）、替换兵种与容错/机动。
  function buildSetup() {
    ["r", "b"].forEach(function (color) {
      var grid = document.querySelector('.char-grid[data-color="' + color + '"]');
      grid.innerHTML = "";
      XQ.CHARACTERS.forEach(function (ch) {
        var card = document.createElement("button");
        card.type = "button";
        card.className = "char-card";
        card.dataset.key = ch.key;
        card.innerHTML =
          '<div class="cname">' + ch.name + '<span class="cpower">★' + ch.power + '</span></div>' +
          '<div class="cskill"><span class="skill-link" title="点击查看技能简介">' + ch.skill +
          '</span><span class="ccd">CD ' + (ch.cd || "动态") + '</span></div>' +
          '<div class="cbadge">替换' + TYPE_NAME[ch.type] + ' · 容错' + ch.tol + '/机动' + ch.mob + '</div>';
        card.querySelector(".skill-link").addEventListener("click", function (ev) {
          ev.stopPropagation();
          openAsk(ch.name + " · " + ch.skill, ch.brief + "\n\n冷却：" + (ch.cd || "按越障数动态") + " 个己方回合", [
            { label: "关闭", cls: "primary", run: function () {} },
          ]);
        });
        card.addEventListener("click", function () {
          toggleChar(color, ch.key);
        });
        grid.appendChild(card);
      });
    });
    renderPicked();
  }

  // 选中/取消一个角色：每方最多 5 个，且不能超过该兵种可替换的位置数。
  function toggleChar(color, key) {
    var list = chosen[color];
    var idx = -1;
    list.forEach(function (it, i) {
      if (it.key === key) idx = i;
    });
    if (idx >= 0) {
      list.splice(idx, 1);
    } else {
      if (list.length >= 5) {
        setStatus("每方最多选择 5 个角色", true);
        return;
      }
      var type = XQ.CHAR_MAP[key].type;
      var usedCount = 0;
      list.forEach(function (it) {
        if (XQ.CHAR_MAP[it.key].type === type) usedCount++;
      });
      if (usedCount >= slotLabels(type).length) {
        setStatus("该兵种可替换的位置已用完", true);
        return;
      }
      var slot = freeSlot(color, type);
      if (slot < 0) {
        setStatus("该兵种可替换的位置已用完", true);
        return;
      }
      list.push({ key: key, slot: slot });
    }
    renderPicked();
  }

  // 刷新已选列表、卡片选中态与“红 x/5 · 黑 y/5”计数。
  function renderPicked() {
    ["r", "b"].forEach(function (color) {
      var host = $("picked" + color.toUpperCase());
      host.innerHTML = "";
      chosen[color].forEach(function (it, i) {
        var meta = XQ.CHAR_MAP[it.key];
        var row = document.createElement("div");
        row.className = "picked-row";
        var name = document.createElement("span");
        name.className = "picked-name";
        name.textContent = meta.name + "（" + TYPE_NAME[meta.type] + "）";
        var del = document.createElement("button");
        del.type = "button";
        del.className = "picked-del";
        del.textContent = "×";
        del.addEventListener("click", function () {
          chosen[color].splice(i, 1);
          renderPicked();
        });
        row.appendChild(name);
        row.appendChild(del);
        host.appendChild(row);
      });
      var grid = document.querySelector('.char-grid[data-color="' + color + '"]');
      grid.querySelectorAll(".char-card").forEach(function (card) {
        var has = chosen[color].some(function (it) {
          return it.key === card.dataset.key;
        });
        card.classList.toggle("on", has);
      });
    });
    $("charCount").textContent = "红 " + chosen.r.length + "/5 · 黑 " + chosen.b.length + "/5";
  }

  // ==========================================================================
  // 二、开局：随机选人 / 开始对局（含摆盘分支）
  // ==========================================================================
  // ---------------- 开局 ----------------
  // 随机选人：双方各 1~5 个角色，按兵种上限（兵 5、其余 2）抽取并分配槽位。
  function randomPick() {
    ["r", "b"].forEach(function (color) {
      chosen[color] = [];
      var count = 1 + Math.floor(Math.random() * 5); // 双方各随机 1~5 个
      var pool = XQ.CHARACTERS.slice();
      for (var i = pool.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var t = pool[i];
        pool[i] = pool[j];
        pool[j] = t;
      }
      var typeCount = { P: 0, C: 0, R: 0, N: 0 };
      for (var k = 0; k < pool.length && chosen[color].length < count; k++) {
        var ch = pool[k];
        var cap = ch.type === "P" ? 5 : 2;
        if (typeCount[ch.type] >= cap) continue;
        typeCount[ch.type]++;
        chosen[color].push({ key: ch.key, slot: freeSlot(color, ch.type) });
      }
    });
    renderPicked();
    setStatus("已随机双方角色，可继续调整或点「开始对局」", false);
  }

  // 开始对局：读取模式与 AI 难度、清悔棋栈/终局标志；
  // 有角色时先进入摆盘（棋盘只放基础棋子，角色进 pending 待摆放区），
  // 没有角色（或 noplace=1）时直接用 createInitialState 开局。
  function startGame() {
    mode = $("aiMode") && $("aiMode").checked ? "ai" : "local";
    aiLevel = ($("aiLevel") && $("aiLevel").value) || "normal";
    undoStack = [];
    over = false;
    resetView();
    $("setup").classList.add("hidden");
    $("over").classList.add("hidden");
    $("drawBtn").style.display = mode === "ai" ? "none" : "";
    placement = !autoSkipPlace && !!(chosen.r.length || chosen.b.length);
    autoSkipPlace = false;
    if (placement) {
      // 棋盘先只放基础棋子，角色放入待摆放区
      game = { state: XQ.createInitialState({ r: [], b: [] }) };
      pending = { r: chosen.r.slice(), b: chosen.b.slice() };
      game.state.captured = [];
      $("placeSide").style.display = "";
      $("placeBar").classList.remove("hidden");
      renderPlacePanel();
      render();
      setStatus("摆盘：把右侧角色拖到棋盘上同类棋子的位置，放完后点「完成摆放，开始对局」", false);
      return;
    }
    game = { state: XQ.createInitialState({ r: chosen.r.slice(), b: chosen.b.slice() }) };
    $("placeSide").style.display = "none";
    $("placeBar").classList.add("hidden");
    render();
    setStatus("红方行棋，点击己方棋子", false);
  }

  // 清空所有交互临时状态（选中、落点、骥/复活/青预览、菜单），不碰对局本身。
  function resetView() {
    selected = null;
    legal = [];
    skillLegal = [];
    jiCand = [];
    jiPick = null;
    jiDest = [];
    revivePick = null;
    pieceMenu = null;
    hintMode = null;
    qingPick = null;
    qingPreview = null;
  }

  // 重新开局：清空选人、回到选人面板（不刷新页面）。
  function restart() {
    chosen = { r: [], b: [] };
    renderPicked();
    resetView();
    $("setup").classList.remove("hidden");
    $("over").classList.add("hidden");
    placement = false;
    placeSel = null;
    pending = { r: [], b: [] };
    if ($("placeBar")) $("placeBar").classList.add("hidden");
    if ($("placeSide")) $("placeSide").style.display = "none";
    closeAsk();
  }

  // ==========================================================================
  // 三、渲染：棋子、高亮、提示层、侧栏
  // ==========================================================================
  // ---------------- 渲染 ----------------
  // 全量重绘：DOM 每次重建，画面完全由 game.state + 交互状态推导，避免增量更新的不一致。
  // 顺序：清层 → 棋子 → 上一步高亮 → 落点提示 → 复活/骥/摆盘/青预览/小菜单 → 侧栏。
  function render() {
    var board = $("board");
    board.querySelectorAll(".piece,.hint,.piece-menu").forEach(function (el) {
      el.remove();
    });
    var st = game.state;
    var forced = XQ.forcedYaActive(st, st.turn);
    var attR = XQ.attackedSquares(st, "r");
    var attB = XQ.attackedSquares(st, "b");

    for (var r = 0; r < XQ.ROWS; r++) {
      for (var c = 0; c < XQ.COLS; c++) {
        var p = st.board[XQ.idx(r, c)];
        if (!p) continue;
        var el = document.createElement("div");
        el.className = "piece " + p.color + (p.char ? " is-char" : "");
        var sq = r + "," + c;
        var enemyMap = p.color === "r" ? attB : attR;
        if (enemyMap[sq] && !XQ.isDefended(st, p.color, r, c)) el.classList.add("danger");
        if (selected && selected.r === r && selected.c === c) el.classList.add("selected");
        if (forced && forced.r === r && forced.c === c) el.classList.add("forced");
        el.textContent = p.text;
        if (p.under) {
          el.classList.add("stacked");
          var u = document.createElement("span");
          u.className = "under";
          u.textContent = p.under.text;
          el.appendChild(u);
        }
        if (p.carry) {
          el.classList.add("carrying");
          var cr = document.createElement("span");
          cr.className = "carry " + p.carry.color;
          cr.textContent = p.carry.text;
          el.appendChild(cr);
        }
        var cd = p.char ? XQ.skillCooldownLeft(st, p) : 0;
        if (cd > 0) {
          var bd = document.createElement("span");
          bd.className = "cd";
          bd.textContent = cd;
          el.appendChild(bd);
        }
        var tip = p.char ? p.text + "（" + XQ.CHAR_MAP[p.char].skill + "）" : p.text;
        if (p.under) tip += " · 叠子（下层 " + p.under.text + " 休眠）";
        if (p.carry) tip += " · 承载 " + p.carry.text + "（休眠）";
        if (cd > 0) tip += " · 冷却 " + cd + " 回合";
        if (p.blockedTurn === st.turnCount[p.color]) tip += " · 本回合不能行动";
        el.title = tip;
        el.dataset.r = r;
        el.dataset.c = c;
        var pos = px(r, c);
        el.style.left = pos.left;
        el.style.top = pos.top;
        el.addEventListener("click", onPieceClick);
        board.appendChild(el);
      }
    }

    // 上一步高亮：白圈显示双方最近动过的棋子，白点显示其起点
    var lm = XQ.lastMoves(st);
    ["r", "b"].forEach(function (color) {
      var e = lm[color];
      if (!e) return;
      if (e.stay) {
        var mp = board.querySelector('.piece[data-r="' + e.stay.r + '"][data-c="' + e.stay.c + '"]');
        if (mp) mp.classList.add("lastmove");
      }
      if (e.moved && e.from) {
        var fd = document.createElement("div");
        fd.className = "hint lastfrom";
        placeHint(fd, { r: e.from.r, c: e.from.c });
        fd.style.pointerEvents = "none";
        board.appendChild(fd);
      }
    });

    // 合并提示：技能目标优先于普通走法，危险标记叠加
    // 提示层合并：同一格既是普通落点又是技能目标时只保留一个（技能优先），
    // 避免两层提示重叠导致点击热区打架。
    var hints = [];
    (qingPick ? [] : legal).forEach(function (m) {
      var occupied = !!st.board[XQ.idx(m.r, m.c)];
      var risky = moveRisky(st, selected, m);
      hints.push({
        r: m.r,
        c: m.c,
        kind: "move",
        occupied: occupied,
        risky: risky,
        run: function () {
          var sel = game.state.board[XQ.idx(selected.r, selected.c)];
          if (sel && sel.under) doStackMove({ r: m.r, c: m.c });
          else doMove(selected, { r: m.r, c: m.c });
        },
      });
    });
    skillLegal.forEach(function (m) {
      var occupied = !!st.board[XQ.idx(m.r, m.c)];
      var h = {
        r: m.r,
        c: m.c,
        kind: "skill",
        occupied: occupied,
        risky: skillRisky(st, selected, m),
        run: function () {
          onSkillTarget({ r: m.r, c: m.c });
        },
      };
      for (var i = 0; i < hints.length; i++) {
        if (hints[i].r === m.r && hints[i].c === m.c) {
          h.risky = hints[i].risky;
          hints[i] = h;
          return;
        }
      }
      hints.push(h);
    });
    hints.forEach(function (h) {
      var el = document.createElement("div");
      var cls = "hint";
      if (h.occupied) cls += " gold"; // 有子（可吃或可叠）→ 黄圈
      else if (h.kind === "skill") cls += " golddot"; // 技能空地落点 → 黄点
      if (h.risky) cls += " risky";
      el.className = cls;
      placeHint(el, h);
      el.addEventListener("click", function (ev) {
        ev.stopPropagation();
        routeTarget(h.r, h.c);
      });
      board.appendChild(el);
    });

    if (revivePick) {
      revivePick.targets.forEach(function (m) {
        var ring = document.createElement("div");
        ring.className = "hint revive";
        placeHint(ring, m);
        ring.addEventListener("click", function (ev) {
          ev.stopPropagation();
          doRevive({ r: m.r, c: m.c });
        });
        board.appendChild(ring);
      });
    } else if (jiPick) {
      jiDest.forEach(function (m) {
        var ring = document.createElement("div");
        ring.className = "hint" + (st.board[XQ.idx(m.r, m.c)] ? " gold" : " golddot");
        placeHint(ring, m);
        ring.addEventListener("click", function (ev) {
          ev.stopPropagation();
          doJiSkill({ r: m.r, c: m.c });
        });
        board.appendChild(ring);
      });
    } else if (jiCand.length) {
      jiCand.forEach(function (m) {
        var tag = document.createElement("div");
        tag.className = "hint ally";
        placeHint(tag, m);
        tag.addEventListener("click", function (ev) {
          ev.stopPropagation();
          if (!selected) return;
          jiPick = { r: m.r, c: m.c };
          jiDest = XQ.jiOptions(game.state, selected, jiPick);
          setStatus("列阵：选择友军要移动到的位置", false);
          render();
        });
        board.appendChild(tag);
      });
    }

    if (placement) {
      if (placeSel) {
        var meta = XQ.CHAR_MAP[placeSel.key];
        validSlots(placeSel.color, meta.type).forEach(function (pos) {
          var h = document.createElement("div");
          h.className = "hint placeok";
          placeHint(h, pos);
          h.addEventListener("click", function (ev) {
            ev.stopPropagation();
            placeChar(placeSel.color, placeSel.key, { r: pos.r, c: pos.c });
          });
          board.appendChild(h);
        });
      }
      board.querySelectorAll(".piece.is-char").forEach(function (el) {
        el.classList.add("placed");
        el.addEventListener("pointerdown", function (ev) {
          ev.preventDefault();
          startDragPlaced(ev, +el.dataset.r, +el.dataset.c);
        });
      });
    }

    if (qingPreview) {
      var enemyAttQ = XQ.attackedSquares(game.state, game.state.turn === "r" ? "b" : "r");
      qingPreview.opts.forEach(function (o) {
        var risky = !!enemyAttQ[o.r + "," + o.c];
        var h = document.createElement("div");
        h.className = "hint golddot" + (risky ? " risky" : "");
        placeHint(h, o);
        h.addEventListener("click", function (ev) {
          ev.stopPropagation();
          commitQing(o);
        });
        board.appendChild(h);
      });
    }
    if (pieceMenu) {
      var posM = px(pieceMenu.r, pieceMenu.c);
      var menu = document.createElement("div");
      menu.className = "piece-menu";
      menu.style.left = posM.left;
      menu.style.top = posM.top;
      // 居中在落点格子内，避免超出棋盘视野
      menu.style.transform = "translate(-50%, -50%)";
      menu.style.pointerEvents = "none";
      menu.querySelectorAll ? null : null;
      pieceMenu.items.forEach(function (item) {
        var b = document.createElement("button");
        b.type = "button";
        b.textContent = item.label;
        if (item.cls) b.className = item.cls;
        b.addEventListener("click", function (ev) {
          ev.stopPropagation();
          pieceMenu = null;
          item.run();
        });
        menu.appendChild(b);
      });
      board.appendChild(menu);
    }

    var turnEl = $("turn");
    turnEl.className = st.turn === "r" ? "red" : "black";
    turnEl.textContent = st.turn === "r" ? "红方行棋" : "黑方行棋";

    $("reviveBtn").disabled = over || !reviveAvailable(st);
    renderDead();
    renderHistory();
  }

  // 危险预警：判断普通落点是否会被对方立刻吃掉（渲染成红点/红圈）。
  /** 模拟走这一步，判断落点是否落在对方攻击范围内 */
  function moveRisky(st, from, to) {
    var ns = XQ.cloneState(st);
    var p = ns.board[XQ.idx(from.r, from.c)];
    if (!p) return false;
    var tgt = ns.board[XQ.idx(to.r, to.c)];
    ns.board[XQ.idx(to.r, to.c)] = p;
    ns.board[XQ.idx(from.r, from.c)] = null;
    if (tgt) ns.captured.push(tgt);
    var att = XQ.attackedSquares(ns, p.color === "r" ? "b" : "r");
    return !!att[to.r + "," + to.c];
  }

  // 技能落点同理；叠放类技能（目标格是己方棋子）只判断该格本身是否受攻。
  /** 技能落点的危险判断（落点会被对方吃则返回 true） */
  function skillRisky(st, from, to) {
    var mover = st.board[XQ.idx(from.r, from.c)];
    if (!mover) return false;
    var ns = XQ.cloneState(st);
    var tgt = ns.board[XQ.idx(to.r, to.c)];
    if (tgt && tgt.color === mover.color) {
      // 叠放类技能：目标是己方棋子，判断该格本身是否受攻
      var enemyAtt0 = XQ.attackedSquares(st, mover.color === "r" ? "b" : "r");
      return !!enemyAtt0[to.r + "," + to.c];
    }
    ns.board[XQ.idx(to.r, to.c)] = mover;
    ns.board[XQ.idx(from.r, from.c)] = null;
    if (tgt) ns.captured.push(tgt);
    var enemyAtt = XQ.attackedSquares(ns, mover.color === "r" ? "b" : "r");
    return !!enemyAtt[to.r + "," + to.c];
  }

  /** 统一点击落点：普通直接走；技能/冲突时在落点弹小窗 */
  // 青技能预览 → 确认：从预览前的原始局面重新完整执行 applySkill（带第二段 step），
  // 成功才真正落地（预览阶段不写历史/死亡区，因此取消可以完全回滚）。
  function commitQing(opt) {
    if (!qingPreview) return;
    var orig = qingPreview.orig;
    var from = qingPreview.from;
    var to = qingPreview.to;
    qingPreview = null;
    qingPick = null;
    undoStack.push(orig);
    var res = XQ.applySkill(orig, from, to, { landing: "move", step: { r: opt.r, c: opt.c } });
    if (res) finishAction(res);
    else {
      game.state = orig;
      resetView();
      render();
      setStatus("该技能当前不可发动", true);
    }
  }

  // 取消青的预览：整局回到释放技能前，青与被吃棋子都复位。
  function cancelQing() {
    if (!qingPreview) return;
    game.state = qingPreview.orig;
    qingPreview = null;
    qingPick = null;
    resetView();
    render();
    setStatus("已取消：青与被吃棋子回到释放技能前", false);
  }

  function routeTarget(r, c) {
    if (!selected) return;
    var st = game.state;
    var sel = st.board[XQ.idx(selected.r, selected.c)];
    var isNormal = inList(legal, r, c);
    var isSkill = inList(skillLegal, r, c);
    if (!isNormal && !isSkill) return;
    var normalRun = function () {
      if (sel && sel.under) doStackMove({ r: r, c: c });
      else doMove(selected, { r: r, c: c });
    };
    // 只有技能目标时弹“使用技能/取消”；同一格普通与技能都可用时增加“不使用技能”。
    if (!isSkill) { normalRun(); return; }
    var items = [{ label: "使用技能", cls: "primary", run: function () { onSkillTarget({ r: r, c: c }); } }];
    if (isNormal) items.push({ label: "不使用技能", run: normalRun });
    items.push({ label: "取消", run: function () { render(); } });
    showPieceMenu(r, c, items);
  }

  // 给提示层元素定位并写回格子坐标（点击处理时从 dataset 反查）。
  function placeHint(el, m) {
    var pos = px(m.r, m.c);
    el.style.left = pos.left;
    el.style.top = pos.top;
    el.style.pointerEvents = "auto";
    el.dataset.r = m.r;
    el.dataset.c = m.c;
  }

  // 复活按钮是否可用：有可复活角色、有可替换格、未被将军、且不是强制鸦回合。
  function reviveAvailable(st) {
    return (
      XQ.reviveCandidates(st, st.turn).length > 0 &&
      XQ.reviveTargets(st, st.turn).length > 0 &&
      !XQ.isInCheck(st, st.turn) &&
      !XQ.forcedYaActive(st, st.turn)
    );
  }

  // 死亡区：角色按「颜色|角色」去重，显示等待回合 / 可复活高亮 / 已复活标记；
  // 基础棋子按种类合并计数（如 ×2）。
  function renderDead() {
    var host = $("deadZone");
    var st = game.state;
    var usedMap = st.reviveUsed || {};
    var groups = {};
    st.captured.forEach(function (p) {
      if (!p) return;
      if (p.char) {
        if (p.reviveUsed) return; // 旧的那条（已复活）不显示
        var key = p.color + "|" + p.char;
        groups[key] = { char: p, count: 1, spent: !!usedMap[p.color + "|" + p.char] };
      } else {
        var k2 = p.color + "|" + p.text;
        if (!groups[k2]) groups[k2] = { plain: p, count: 0 };
        groups[k2].count++;
      }
    });
    function chip(p, color, extraClass, title) {
      return '<span class="chip ' + color + (extraClass ? " " + extraClass : "") + '" title="' + (title || "") + '">' + p.text + "</span>";
    }
    function row(label, color, html) {
      if (!html) return "";
      return '<div class="row"><span class="tag">' + label + "：</span>" + html + "</div>";
    }
    var redHtml = "",
      blackHtml = "";
    Object.keys(groups).forEach(function (key) {
      var g = groups[key];
      var color = key.charAt(0);
      var html;
      if (g.char) {
        var p = g.char;
        if (g.spent) {
          html = chip(p, color, "", "已复活过一次，再次阵亡（不可再复活）");
          if (color === "r") redHtml += html;
          else blackHtml += html;
          return;
        }
        var wait = (p.reviveAt || 0) - st.turnCount[color];
        if (wait > 0) {
          html = '<span class="chip ' + color + ' wait" title="还需 ' + wait + ' 个己方回合可复活">' + p.text + '<i>' + wait + "</i></span>";
        } else {
          html = chip(p, color, "revivable", "现在可以复活");
        }
      } else {
        html = chip(g.plain, color, "", "基础棋子") + (g.count > 1 ? '<span class="chip-more">×' + g.count + "</span>" : "");
      }
      if (color === "r") redHtml += html;
      else blackHtml += html;
    });
    host.innerHTML =
      row("红方阵亡", "r", redHtml) + row("黑方阵亡", "b", blackHtml) ||
      '<div class="row"><span class="tag">暂无阵亡棋子</span></div>';
    // 复活按钮：可复活时高亮
    var btn = $("reviveBtn");
    if (btn) btn.classList.toggle("ready", reviveAvailable(st));
  }

  // 走棋记录：显示最近 80 步；技能行动附加说明（原地/前进、越障数、青退格、叠子…），
  // 每步带真实序号，列表自动滚动到底部。
  function renderHistory() {
    var host = $("history");
    host.innerHTML = "";
    var hist = game.state.history;
    var start = Math.max(0, hist.length - 80);
    for (var i = start; i < hist.length; i++) {
      var m = hist[i];
      var li = document.createElement("li");
      var no = document.createElement("span");
      no.className = "hist-no";
      no.textContent = i + 1 + ".";
      li.appendChild(no);
      var who = m.color === "r" ? "红 " : "黑 ";
      if (m.skill === "revive") {
        var cm = XQ.CHAR_MAP[m.char];
        li.appendChild(document.createTextNode(
          who + "复活 " + (cm ? cm.name : "角色") + " 于 " + coordText(m.to.r, m.to.c) +
          "（替换 " + (m.capture || "基础棋子") + "）"
        ));
        host.appendChild(li);
        continue;
      }
      var name = XQ.NAME[m.color][m.piece] || "";
      var tag = "";
      if (m.skill === "chuan") tag = m.landing ? "前进落点" : "原地不动";
      else if (m.skill === "ran") tag = "原地不动";
      else if (m.skill === "si") tag = "车式吃";
      else if (m.skill === "feng") tag = "越障 " + (m.crossed || 0) + " 子";
      else if (m.skill === "qing") tag = "再退一格" + (m.step ? " → " + coordText(m.step.r, m.step.c) : "");
      else if (m.skill === "ji") tag = "列阵";
      else if (m.skill === "ya") {
        if (m.autoReturn) tag = "无路自动返回";
        else if (m.stack) tag = "叠子（下层 " + m.stack + "）";
        else tag = "解除叠子（" + (m.unstack || "") + "）";
      } else if (m.skill === "ling") tag = m.drop ? "落地 " + m.drop : "叠载 " + (m.carry || "") + "（休眠）";
      var capText = m.capture || "";
      if (m.capture2) capText += (capText ? "、" : "") + m.capture2;
      li.appendChild(document.createTextNode(
        who + name + " " + coordText(m.from.r, m.from.c) +
        (m.landing ? " → " : " ⇒ ") + coordText(m.to.r, m.to.c) +
        (capText ? " 吃 " + capText : "") + (tag ? "（" + tag + "）" : "")
      ));
      host.appendChild(li);
    }
    host.scrollTop = host.scrollHeight;
  }

  // ==========================================================================
  // 四、摆盘：把选好的角色拖到棋盘上替换同类基础棋子
  // ==========================================================================
  // ---------------- 摆盘（拖拽 / 点击） ----------------
  // 基础棋子的初始格：角色只能放在这些同类棋子的位置上（与 rules.js 的初始布局一致）。
  function baseSlots(color, type) {
    var rows = color === "r" ? { P: 6, C: 7, R: 9, N: 9 } : { P: 3, C: 2, R: 0, N: 0 };
    if (type === "P") return [0, 2, 4, 6, 8].map(function (c) { return { r: rows.P, c: c }; });
    if (type === "C") return [1, 7].map(function (c) { return { r: rows.C, c: c }; });
    var cols = type === "R" ? [0, 8] : [1, 7];
    return cols.map(function (c) { return { r: rows[type], c: c }; });
  }

  // 当前可放的槽位：必须是己方同类棋子；已放角色的格也允许互换（swap 标记）。
  function validSlots(color, type) {
    var res = [];
    baseSlots(color, type).forEach(function (pos, i) {
      var p = game.state.board[XQ.idx(pos.r, pos.c)];
      if (!p) return;
      if (p.color !== color || p.type !== type) return;
      if (p.char && !(p.color === color && p.type === type)) return; // 可互换同类角色
      res.push({ r: pos.r, c: pos.c, slot: i, swap: !!p.char });
    });
    return res;
  }

  // 右侧“待摆放角色”面板：点击选中后再点棋盘，或直接拖拽。
  function renderPlacePanel() {
    var host = $("placeChips");
    host.innerHTML = "";
    ["r", "b"].forEach(function (color) {
      pending[color].forEach(function (it) {
        var meta = XQ.CHAR_MAP[it.key];
        var chip = document.createElement("div");
        chip.className = "place-chip " + color;
        chip.textContent = meta.name;
        chip.addEventListener("click", function () {
          placeSel = { color: color, key: it.key };
          setStatus("已选中「" + meta.name + "」：点棋盘上同类棋子的位置", false);
          render();
        });
        chip.addEventListener("pointerdown", function (ev) {
          startDragFromPanel(ev, color, it.key);
        });
        host.appendChild(chip);
      });
    });
    if (!pending.r.length && !pending.b.length) {
      var done = document.createElement("div");
      done.className = "helptext";
      done.textContent = "全部角色已摆放，点下方「完成摆放，开始对局」。";
      host.appendChild(done);
    }
  }

  // 从面板拖拽：生成跟随鼠标的 ghost + 合法槽位蓝圈；松手按坐标判定是否放入。
  function startDragFromPanel(ev, color, key) {
    ev.preventDefault();
    if (dragInfo) return;
    var meta = XQ.CHAR_MAP[key];
    dragInfo = { color: color, key: key };
    var ghost = document.createElement("div");
    ghost.className = "drag-ghost piece " + color + " is-char";
    ghost.textContent = meta.name;
    ghost.style.left = ev.clientX + "px";
    ghost.style.top = ev.clientY + "px";
    document.body.appendChild(ghost);
    dragInfo.ghost = ghost;
    var slots = validSlots(color, meta.type);
    dragInfo.slots = slots;
    var overlays = slots.map(function (pos) {
      var h = document.createElement("div");
      h.className = "hint placeok";
      placeHint(h, pos);
      h.style.pointerEvents = "none";
      $("board").appendChild(h);
      return h;
    });

    function move(e2) {
      ghost.style.left = e2.clientX + "px";
      ghost.style.top = e2.clientY + "px";
    }
    function up(e2) {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      ghost.remove();
      overlays.forEach(function (h) { h.remove(); });
      var t = squareAt(e2.clientX, e2.clientY);
      var ok = t && slots.some(function (v) { return v.r === t.r && v.c === t.c; });
      dragInfo = null;
      if (ok) placeChar(color, key, t);
      else render();
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  // 拖动已入场的角色：可与其他同类角色互换；没拖动（位移 <6px）则交给 click 取回。
  function startDragPlaced(ev, r, c) {
    var p = game.state.board[XQ.idx(r, c)];
    if (!p || !p.char || dragInfo) return;
    var meta = XQ.CHAR_MAP[p.char];
    var slots = validSlots(p.color, meta.type);
    var moved = false;
    var ghost = document.createElement("div");
    ghost.className = "drag-ghost piece " + p.color + " is-char";
    ghost.textContent = meta.name;
    ghost.style.left = ev.clientX + "px";
    ghost.style.top = ev.clientY + "px";
    document.body.appendChild(ghost);
    var overlays = slots.map(function (pos) {
      var h = document.createElement("div");
      h.className = "hint placeok";
      placeHint(h, pos);
      h.style.pointerEvents = "none";
      $("board").appendChild(h);
      return h;
    });
    function move(e2) {
      if (Math.abs(e2.clientX - ev.clientX) + Math.abs(e2.clientY - ev.clientY) > 6) moved = true;
      ghost.style.left = e2.clientX + "px";
      ghost.style.top = e2.clientY + "px";
    }
    function up(e2) {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      ghost.remove();
      overlays.forEach(function (h) { h.remove(); });
      if (!moved) return; // 单击交给 click（取回）
      var t = squareAt(e2.clientX, e2.clientY);
      var ok = t && slots.some(function (v) { return v.r === t.r && v.c === t.c; });
      if (ok) placeChar(p.color, p.char, t, { r: r, c: c });
      else render();
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  // 屏幕/鼠标坐标 → 棋盘行列：用棋盘 DOM 的实际尺寸反算，缩放后依然准确。
  function squareAt(x, y) {
    var rect = $("board").getBoundingClientRect();
    var px = ((x - rect.left) / rect.width) * GEO.W;
    var py = ((y - rect.top) / rect.height) * GEO.H;
    var c = Math.round((px - GEO.ML) / GEO.CELL);
    var r = Math.round((py - GEO.MT) / GEO.GELL); /* 兼容拼写 */
    r = Math.round((py - GEO.MT) / GEO.CELL);
    if (r < 0 || r > 9 || c < 0 || c > 8) return null;
    return { r: r, c: c };
  }

  // 摆入一个角色，分三种情况：
  //   1) 目标格已有角色且来自拖动（fromPos）→ 两个角色互换位置；
  //   2) 目标格已有角色、来自待摆放区 → 原角色回待摆放区，新角色入场；
  //   3) 目标格是基础棋子 → 直接替换。
  // 摆入的角色 readyTurn=4，与 rules.js 开局的 3 回合技能冷却一致。
  function placeChar(color, key, pos, fromPos) {
    var meta = XQ.CHAR_MAP[key];
    var slot = -1;
    baseSlots(color, meta.type).forEach(function (bs, i) {
      if (bs.r === pos.r && bs.c === pos.c) slot = i;
    });
    if (slot < 0) return;
    var existing = game.state.board[XQ.idx(pos.r, pos.c)];
    var p;
    if (existing && existing.char && fromPos) {
      // 已入场角色互换位置
      var a = game.state.board[XQ.idx(fromPos.r, fromPos.c)];
      game.state.board[XQ.idx(fromPos.r, fromPos.c)] = existing;
      game.state.board[XQ.idx(pos.r, pos.c)] = a;
      var slotA = -1;
      baseSlots(color, a.char ? XQ.CHAR_MAP[a.char].type : a.type).forEach(function (bs, i) {
        if (bs.r === fromPos.r && bs.c === fromPos.c) slotA = i;
      });
      chosen[color].forEach(function (it) {
        if (it.key === existing.char) it.slot = slot;
        if (a.char && it.key === a.char) it.slot = slotA;
      });
      placeSel = null;
      renderPlacePanel();
      render();
      setStatus("两名角色已互换位置", false);
      return;
    }
    if (existing && existing.char && !fromPos) {
      // 角色池中的角色放到已摆放角色上：原角色回池
      pending[color].push({ key: existing.char });
      chosen[color].forEach(function (it) {
        if (it.key === existing.char) it.slot = -1;
      });
    }
    p = XQ.makePiece(meta.type, color, key);
    p.readyTurn = 4; // 开局 CD 3
    game.state.board[XQ.idx(pos.r, pos.c)] = p;
    if (fromPos) game.state.board[XQ.idx(fromPos.r, fromPos.c)] = XQ.makePiece(meta.type, color);
    chosen[color].forEach(function (it) {
      if (it.key === key) it.slot = slot;
    });
    pending[color] = pending[color].filter(function (it) { return it.key !== key; });
    placeSel = null;
    renderPlacePanel();
    render();
    setStatus("已放好「" + meta.name + "」，继续摆放或点「完成摆放，开始对局」", false);
  }

  // 点击已入场角色：取回待摆放区，该格恢复为基础棋子。
  function removeChar(r, c) {
    var p = game.state.board[XQ.idx(r, c)];
    if (!p || !p.char) return;
    pending[p.color].push({ key: p.char });
    game.state.board[XQ.idx(r, c)] = XQ.makePiece(p.type, p.color);
    chosen[p.color].forEach(function (it) {
      if (it.key === p.char) it.slot = -1;
    });
    placeSel = null;
    renderPlacePanel();
    render();
    setStatus("已取回「" + p.text + "」，重新拖放即可", false);
  }

  // 完成摆放：还有角色没摆时拦截；否则隐藏摆盘 UI，进入红方行棋。
  function finishPlacement() {
    if (pending.r.length || pending.b.length) {
      setStatus("还有角色没有摆放（右侧待摆放区）", true);
      return;
    }
    placement = false;
    placeSel = null;
    $("placeSide").style.display = "none";
    $("placeBar").classList.add("hidden");
    resetView();
    render();
    setStatus("红方行棋，点击己方棋子", false);
  }

  // ==========================================================================
  // 五、棋盘交互：点击分派、选中、技能目标与落点菜单
  // ==========================================================================
  // ---------------- 交互 ----------------  // ---------------- 交互 ----------------
  // 棋盘点击总入口。分派顺序很重要（先处理“当前正在进行的选择”）：
  //   摆盘 → 青预览取消 → 复活目标 → 骥第二段 → 骥友军 → 已选棋子的落点 → 选新棋子。
  // 强制鸦回合、染被封锁回合、非本方棋子在这里拦截并给出状态提示。
  function onPieceClick(ev) {
    ev.stopPropagation();
    if (over || aiBusy) return;
    var r = +this.dataset.r;
    var c = +this.dataset.c;
    var st = game.state;
    var p = st.board[XQ.idx(r, c)];
    if (placement) {
      if (p && p.char) {
        removeChar(r, c);
        return;
      }
      if (placeSel) placeChar(placeSel.color, placeSel.key, { r: r, c: c });
      return;
    }

    if (qingPreview) {
      cancelQing();
      return;
    }
    if (revivePick && inList(revivePick.targets, r, c)) {
      doRevive({ r: r, c: c });
      return;
    }
    if (selected && jiPick && inList(jiDest, r, c)) {
      showPieceMenu(r, c, [
        { label: "使用技能", cls: "primary", run: function () { doJiSkill({ r: r, c: c }); } },
        { label: "取消", run: function () { render(); } },
      ]);
      return;
    }
    if (selected && !jiPick && inList(jiCand, r, c)) {
      showPieceMenu(r, c, [
        { label: "使用技能", cls: "primary", run: function () {
          jiPick = { r: r, c: c };
          jiDest = XQ.jiOptions(game.state, selected, jiPick);
          setStatus("列阵：选择友军要移动到的位置", false);
          render();
        } },
        { label: "取消", run: function () { render(); } },
      ]);
      return;
    }

    var isNormal = inList(legal, r, c);
    var isSkill = inList(skillLegal, r, c);
    if (selected && (isNormal || isSkill)) {
      routeTarget(r, c);
      return;
    }

    if (!p || p.color !== st.turn) {
      if (selected) setStatus("只能选择己方棋子", false);
      return;
    }
    var forced = XQ.forcedYaActive(st, st.turn);
    if (forced && !(forced.r === r && forced.c === c)) {
      if (XQ.isInCheck(st, st.turn)) setStatus("被将军：本回合强制行动解除，请先应将", true);
      else setStatus("鸦必须行动（马踏山河），只能移动叠子上的鸦", true);
      return;
    }
    if (p.blockedTurn === st.turnCount[p.color]) {
      setStatus("染本回合不能行动（技能代价）", true);
      return;
    }
    selectPiece(r, c);
  }

  // 在落点旁弹小菜单（使用技能 / 不使用技能 / 取消），点击后执行对应回调。
  function showPieceMenu(r, c, items) {
    pieceMenu = { r: r, c: c, items: items };
    render();
  }

  // 选中棋子：缓存普通走法/技能目标/骥候选，按角色给出状态文案；
  // 叠子上的鸦走特殊分支（只能按 stackMoveTargets 移动）。
  function selectPiece(r, c) {
    var st = game.state;
    var p = st.board[XQ.idx(r, c)];
    selected = { r: r, c: c };
    legal = [];
    skillLegal = [];
    jiCand = [];
    jiPick = null;
    jiDest = [];
    revivePick = null;

    if (p.under) {
      legal = XQ.stackMoveTargets(st, r, c);
      setStatus(legal.length ? "鸦必须行动：点选落点（无视蹩马腿）" : "这枚叠子上的鸦当前没有合法走法", !legal.length);
      render();
      return;
    }

    legal = XQ.legalMovesFrom(st, r, c);
    skillLegal = XQ.skillMoves(st, r, c);
    if (p.char === "ji" && XQ.isSkillReady(st, p)) jiCand = XQ.jiCandidates(st, r, c);
    if (p.carry) {
      setStatus("零正在承载：" + p.carry.text + "（不能吃子；落点正前方须为空，移动后立即落地）", false);
    } else if (!legal.length && !skillLegal.length && !jiCand.length) {
      setStatus("这枚棋子当前没有合法走法", false);
    } else if (p.char) {
      var cd = XQ.skillCooldownLeft(st, p);
      var sn = XQ.CHAR_MAP[p.char].skill;
      if (cd > 0) setStatus(p.text + "：" + sn + "（冷却 " + cd + " 回合）", false);
      else setStatus(p.text + "：" + sn + "（可发动）", false);
    } else {
      setStatus("已选中 " + p.text + "，点击蓝点走子", false);
    }
    render();
  }

  // 技能确认弹窗的简写（确定使用技能 / 取消）。
  function confirmThen(title, msg, fn) {
    openAsk(title, msg, [
      { label: "确定使用技能", cls: "primary", run: fn },
      { label: "取消", cls: "ghost", run: function () {} },
    ]);
  }

  // 技能目标点击后按角色分派：
  //   川 → 原地/前进二选一；染 → 直接原地发动；丝/枫 → 移动到目标；
  //   青 → 进入“假吃”预览态再选退格；鸦/零 → 叠子类技能。
  function onSkillTarget(to) {
    if (!selected) return;
    var p = game.state.board[XQ.idx(selected.r, selected.c)];
    if (!p || !p.char) return;
    var ch = p.char;
    if (ch === "chuan") {
      showPieceMenu(to.r, to.c, [
        { label: "原地不动", run: function () { doSkill(to, "stay"); } },
        { label: "前进落点", cls: "primary", run: function () { doSkill(to, "move"); } },
        { label: "取消", run: function () { render(); } },
      ]);
    } else if (ch === "qing") {
      // 预览态：青先走到目标格，被吃棋子假死垫在下面（不进死亡区/历史）
      var orig = game.state;
      var from = { r: selected.r, c: selected.c };
      var ns = XQ.cloneState(orig);
      var top = ns.board[XQ.idx(from.r, from.c)];
      var victim = ns.board[XQ.idx(to.r, to.c)];
      ns.board[XQ.idx(to.r, to.c)] = top;
      ns.board[XQ.idx(from.r, from.c)] = null;
      qingPreview = {
        orig: orig,
        from: from,
        to: { r: to.r, c: to.c },
        victim: victim,
        opts: XQ.qingOptions(orig, from, to),
      };
      game.state = ns;
      selected = { r: to.r, c: to.c };
      legal = [];
      skillLegal = [];
      qingPick = null;
      showPieceMenu(to.r, to.c, [{ label: "取消", run: cancelQing }]);
      setStatus("青已吃到目标（被吃棋子暂为假死）：点黄点选择退格方向，或取消", false);
      render();
    } else if (ch === "ran") {
      doSkill(to, "stay");
    } else if (ch === "feng" || ch === "si") {
      doSkill(to, "move");
    } else if (ch === "ya") {
      doStack(to);
    } else if (ch === "ling") {
      doZeroStack();
    }
  }

  // 同一目标既能普通吃子又能技能处理时的选择弹窗。
  // 当前主流程走 showPieceMenu/routeTarget，本函数为保留的备选入口（暂未被调用）。
  function openCaptureChoice(to) {
    var p = game.state.board[XQ.idx(selected.r, selected.c)];
    var ch = p && p.char;
    var has = inList(skillLegal, to.r, to.c);
    var options = [];
    options.push({ label: "取消", cls: "ghost", run: function () {} });
    if (has && ch === "chuan") {
      options.push({ label: "技能 · 原地不动", cls: "ghost", run: function () { doSkill(to, "stay"); } });
      options.push({ label: "技能 · 前进落点", cls: "primary", run: function () { doSkill(to, "move"); } });
      options.push({ label: "普通吃子（落到目标格）", cls: "ghost", run: function () { doMove(selected, to); } });
    } else if (has && ch === "ran") {
      options.push({ label: "技能 · 万花丛中过", cls: "primary", run: function () { doSkill(to, "stay"); } });
      options.push({ label: "普通吃子（落到目标格）", cls: "ghost", run: function () { doMove(selected, to); } });
    } else if (has && ch === "qing") {
      XQ.qingOptions(game.state, selected, to).forEach(function (o) {
        options.push({
          label: (o.dir === "origin" ? "技能 · 沿原路退到 " : "技能 · 朝己方退到 ") + coordText(o.r, o.c) + (o.capture ? "（再吃）" : ""),
          cls: "primary",
          run: function () {
            doSkill(to, "move", { step: { r: o.r, c: o.c } });
          },
        });
      });
      options.push({ label: "普通吃子（落到目标格）", cls: "ghost", run: function () { doMove(selected, to); } });
    } else {
      doMove(selected, to);
      return;
    }
    openAsk("选择吃子方式", "同一目标可以用普通吃子或技能处理。", options);
  }

  // ==========================================================================
  // 六、行动执行：先压悔棋栈 → 调 rules.js → finishAction 统一收尾
  // ==========================================================================
  // ---------------- 行动 ----------------
  // 行动前快照：把当前 state 压入悔棋栈（上限 100 步）。
  function snapshot() {
    undoStack.push(game.state);
    if (undoStack.length > 100) undoStack.shift();
  }

  // 走子；若选中的是叠子上的鸦，转到 doStackMove（必须走“离开叠子格”的结算）。
  function doMove(from, to) {
    var p = game.state.board[XQ.idx(from.r, from.c)];
    if (p && p.under) {
      doStackMove(to); // 叠子上的鸦：必须走“离开叠子格”的结算
      return;
    }
    snapshot();
    var res = XQ.applyMove(game.state, from, to);
    if (res) finishAction(res);
  }
  function doSkill(to, landing, extra) {
    snapshot();
    var opts = { landing: landing };
    if (extra && extra.step) opts.step = extra.step;
    var res = XQ.applySkill(game.state, selected, to, opts);
    closeAsk();
    if (res) finishAction(res);
    else setStatus("该技能当前不可发动", true);
  }
  function doStack(to) {
    snapshot();
    var res = XQ.applyStack(game.state, selected, to);
    if (res) finishAction(res);
    else setStatus("马踏山河无法发动", true);
  }
  function doStackMove(to) {
    snapshot();
    var res = XQ.applyStackMove(game.state, selected, to);
    if (res) finishAction(res);
    else setStatus("这枚鸦当前不能走到那里", true);
  }
  function doJiSkill(dest) {
    snapshot();
    var res = XQ.applyJiSkill(game.state, selected, jiPick, dest);
    if (res) finishAction(res);
    else setStatus("列阵无法发动（可能造成己方被将军）", true);
  }
  function doZeroStack() {
    snapshot();
    var res = XQ.applyZeroStack(game.state, selected);
    if (res) finishAction(res);
    else setStatus("可视零界无法发动", true);
  }
  function doRevive(to) {
    snapshot();
    var res = XQ.applyRevive(game.state, revivePick.charKey, to);
    if (res) finishAction(res);
    else setStatus("复活无法发动", true);
  }

  // 所有行动的统一收尾：替换局面 → 清交互状态 → 重绘 → 终局/将军/强制鸦提示 → 轮到 AI 则触发。
  // res 来自 rules.js：{state, captured, check, status, drawReason, ...}。
  function finishAction(res) {
    game.state = res.state;
    resetView();
    render();
    if (res.status && res.status !== "playing") {
      over = true;
      if (res.status === "draw") {
        $("overTitle").textContent = "和棋";
        $("overReason").textContent = "（" + (res.drawReason || "双方同意") + "）";
        $("over").classList.remove("hidden");
        setStatus("和棋：" + (res.drawReason || ""), false);
        return;
      }
      var winner = res.status === "red" ? "红方" : "黑方";
      var reason = res.drawReason || (res.check ? "将死" : "困毙");
      $("overTitle").textContent = winner + "胜";
      $("overReason").textContent = "（" + reason + "）";
      $("over").classList.remove("hidden");
      setStatus(winner + "胜：" + reason, true);
      return;
    }
    if (res.check) setStatus("将军！请应将", true);
    else {
      var f = XQ.forcedYaActive(game.state, game.state.turn);
      if (f) setStatus("鸦必须行动（马踏山河）", true);
      else setStatus((game.state.turn === "r" ? "红方" : "黑方") + "行棋", false);
    }
    maybeAI();
  }

  // ==========================================================================
  // 七、悔棋 / 求和 / 认输
  // ==========================================================================
  // ---------------- 悔棋 / 求和 ----------------
  // 悔棋：双人模式需对方同意；人机模式直接悔到“轮到自己”的局面（把 AI 的应手一起退回）。
  function undo() {
    if (placement) return;
    if (!undoStack.length) {
      setStatus("没有可悔的棋", false);
      return;
    }
    var doIt = function () {
      game.state = undoStack.pop();
      if (mode === "ai") {
        while (game.state.turn !== "r" && undoStack.length) game.state = undoStack.pop();
      }
      over = false;
      resetView();
      $("over").classList.add("hidden");
      render();
      setStatus("已悔棋，请重新走子", false);
    };
    if (mode === "ai") doIt();
    else {
      openAsk("悔棋", "请求悔棋，对方是否同意？", [
        { label: "同意", cls: "primary", run: doIt },
        { label: "拒绝", cls: "ghost", run: function () { setStatus("对方拒绝悔棋", false); } },
      ]);
    }
  }

  // 认输：当前行动方认输，对方胜。
  function resign() {
    if (placement || over) return;
    var side = game.state.turn === "r" ? "红方" : "黑方";
    openAsk("认输", side + "确认认输？", [
      { label: "确认认输", cls: "primary", run: function () {
        over = true;
        var winner = side === "红方" ? "黑方" : "红方";
        $("overTitle").textContent = winner + "胜";
        $("overReason").textContent = "（" + side + "认输）";
        $("over").classList.remove("hidden");
        setStatus(winner + "胜（" + side + "认输）", true);
      } },
      { label: "取消", cls: "ghost", run: function () {} },
    ]);
  }

  // 求和：双人模式弹窗征求对方同意；人机模式不提供（按钮隐藏）。
  function offerDraw() {
    if (placement || mode === "ai") return;
    openAsk("求和", "你提出和棋，对方是否接受？", [
      {
        label: "接受和棋",
        cls: "primary",
        run: function () {
          over = true;
          $("overTitle").textContent = "和棋";
          $("overReason").textContent = "（双方同意）";
          $("over").classList.remove("hidden");
          setStatus("和棋", false);
        },
      },
      { label: "拒绝", cls: "ghost", run: function () { setStatus("对方拒绝和棋", false); } },
    ]);
  }

  // ==========================================================================
  // 八、复活
  // ==========================================================================
  // ---------------- 复活 ----------------
  // 复活入口：先做前置检查（终局/摆盘/被将军），列出可复活角色；
  // 选中后进入 revivePick 状态，由玩家点击己方半场的基础棋子完成替换。
  function openRevive() {
    var st = game.state;
    if (over || placement) return;
    if (XQ.isInCheck(st, st.turn)) {
      setStatus("被将军时不能复活", true);
      return;
    }
    var cands = XQ.reviveCandidates(st, st.turn);
    if (!cands.length) {
      setStatus("没有可复活的角色（需等待 2 个己方回合，且每个角色限复活 1 次）", false);
      return;
    }
    var targets = XQ.reviveTargets(st, st.turn);
    if (!targets.length) {
      setStatus("己方半场没有可替换的基础棋子", false);
      return;
    }
    var options = cands.map(function (p) {
      return {
        label: "复活 " + p.text,
        cls: "primary",
        run: function () {
          revivePick = { charKey: p.char, targets: targets };
          selected = null;
          legal = [];
          skillLegal = [];
          jiCand = [];
          render();
          setStatus("请选择要替换的己方半场基础棋子（点击红圈）", false);
        },
      };
    });
    options.push({ label: "取消", cls: "ghost", run: function () {} });
    openAsk("复活", "选择要复活的角色（每个角色限 1 次）", options);
  }

  // ==========================================================================
  // 九、人机 AI（电脑执黑）
  // ==========================================================================
  // 架构：generateActions 生成候选（普通走法排序截断 + 全部技能 + 复活）
  //   → 快速结算 fn(true) 得到候选局面 → scoreResult 评估排序
  //   → 靠前候选做完整结算 fn(false) 复核（困难档再加“对手最佳吃子应手”一层）
  //   → periodicDeepSearch 每隔 N 个 AI 回合做一次更宽的应手搜索
  //   → AI_BUDGET 控制时间预算；异常或无候选时兜底随机走一步。
  // ---------------- 人机 ----------------
  // 棋子基础价值：帅/将极大（被吃≈输），车 1000、炮 500、马 450、士象 200、兵 100。
  var AI_VAL = { K: 100000, R: 1000, N: 450, C: 500, A: 200, B: 200, P: 100 };
  // 每档难度的思考预算（毫秒）；周期性深搜的 deadline 取 2 倍预算。
  var AI_BUDGET = { easy: 80, normal: 300, hard: 600 };

  // 棋子价值 = 兵种基础值 × (1 + 0.07 × 角色 power)，让角色略贵但不过度执念。
  function pieceVal(p) {
    var v = AI_VAL[p.type] || 100;
    if (p.char) {
      var pw = (XQ.CHAR_MAP[p.char] && XQ.CHAR_MAP[p.char].power) || 3;
      v = Math.round(v * (1.0 + 0.07 * pw)); // 角色略加分，避免过度执念
    }
    return v;
  }

  // 中心区域（河界附近的中路），用于评估中心控制与走法排序。
  function inCenter(r, c) {
    return r >= 3 && r <= 6 && c >= 3 && c <= 5;
  }

  // 局面评估（正分利于 color）：子力差 + 兵推进/中心 + 悬子双向惩罚 + 开局出子
  // + 中心控制 + 活动空间。只用于同一层候选间排序，不追求绝对精确。
  function evalState(st, color) {
    var score = 0;
    var other = color === "r" ? "b" : "r";
    var attEnemy = XQ.attackedSquares(st, other);
    var attMine = XQ.attackedSquares(st, color);
    var ply = (st.history && st.history.length) || 0;
    var opening = ply < 16;
    var backRow = color === "r" ? 9 : 0;
    var undeveloped = 0;
    var baseRow = color === "r" ? 9 : 0;
    for (var r = 0; r < 10; r++) {
      for (var c = 0; c < 9; c++) {
        var p = st.board[XQ.idx(r, c)];
        if (!p) continue;
        var sq = r + "," + c;
        var mine = p.color === color;
        var v = pieceVal(p);
        score += mine ? v : -v;
        // 兵推进与中心
        if (p.type === "P") {
          var adv = color === "r" ? 9 - r : r;
          var enemyAdv = color === "r" ? r : 9 - r;
          if (mine) score += adv * 4 + (inCenter(r, c) ? 14 : 0);
          else score -= enemyAdv * 4 + (inCenter(r, c) ? 14 : 0);
        }
        // 悬子（无根）双向惩罚
        if (mine) {
          if (attEnemy[sq] && !XQ.isDefended(st, color, r, c)) score -= v * 0.55;
        } else {
          if (attMine[sq] && !XQ.isDefended(st, other, r, c)) score += v * 0.55;
        }
        // 开局出子
        if (opening && mine && (p.type === "N" || p.type === "C") && r === baseRow) undeveloped++;
        // 王的安全：士象在宫
        // 历史遗留的空分支（条件恒为 false 时无操作）：士象守宫分已移到 guardScore，
        // 这里不改动行为，保留原样。
        if (mine && (p.type === "A" || p.type === "B") && inCenter(p.r !== undefined ? p.r : r, 0) === false) {
          // 用宫格判断
        }
      }
    }
    // 中心控制
    var myC = 0, oppC = 0;
    [[4, 4], [4, 3], [4, 5], [5, 4], [3, 4], [6, 4], [4, 2], [4, 6]].forEach(function (cc) {
      var k = cc[0] + "," + cc[1];
      if (attMine[k]) myC++;
      if (attEnemy[k]) oppC++;
    });
    score += (myC - oppC) * 6;
    // 活动空间：控制格数量差
    var myA = 0, oppA = 0;
    for (var key in attMine) if (attMine[key]) myA++;
    for (var key2 in attEnemy) if (attEnemy[key2]) oppA++;
    score += (myA - oppA) * 0.8;
    score -= undeveloped * 10; // 出子权重
    return score;
  }

  // 士象守宫分：黑方士象在九宫（r<=2）+12；红方在九宫（r>=7）-12，鼓励开局护驾。
  function guardScore(st) {
    // 士象在宫加分：黑方宮 row0-2, 红方 row7-9
    var s = 0;
    for (var r = 0; r < 10; r++) {
      for (var c = 3; c <= 5; c++) {
        var p = st.board[XQ.idx(r, c)];
        if (!p) continue;
        if (p.type !== "A" && p.type !== "B") continue;
        if (p.color === "b" && r <= 2) s += 12;
        if (p.color === "r" && r >= 7) s -= 12;
      }
    }
    return s;
  }

  // 快速风险估计：该方当前「无根且被攻击」的棋子总价值，用来扣减走后可能被白吃的分数。
  function quickAttackScore(st, color) {
    // 该方无根子被对方攻击的总价值（用于估计下一步损失）
    var other = color === "r" ? "b" : "r";
    var attEnemy = XQ.attackedSquares(st, other);
    var sum = 0;
    for (var r = 0; r < 10; r++) {
      for (var c = 0; c < 9; c++) {
        var p = st.board[XQ.idx(r, c)];
        if (!p || p.color !== color) continue;
        var sq = r + "," + c;
        if (attEnemy[sq] && !XQ.isDefended(st, color, r, c)) sum += pieceVal(p);
      }
    }
    return sum;
  }

  // 走法排序：吃大子、占中心、动兵/马/炮优先，让截断后的候选更可能包含好棋。
  function moveOrderScore(st, m) {
    var t = st.board[XQ.idx(m.r, m.c)];
    var s = 0;
    if (t) s += pieceVal(t) * 1.3;
    if (inCenter(m.r, m.c)) s += 24;
    var p = st.board[XQ.idx(m.from.r, m.from.c)];
    if (p.type === "P") s += 10;
    if (p.type === "N" || p.type === "C") s += 8;
    return s;
  }

  // 生成 AI 候选（返回“行动函数”数组：接 fast 参数，返回 rules.js 的结算结果）：
  //   - 普通走法：全部合法走法排序后按难度截断（简单 10 / 普通 22 / 困难 30）；
  //   - 技能：枚举所有就绪角色的技能目标（川两种 landing、青多个退格、骥两段组合）；
  //   - 复活：最多 2 个角色 × 2 个最弱替换格，避免候选数量爆炸。
  // 每个候选挂 meta.kind/char，便于调试（window.__aiKind）与后续分层筛选。
  /** 生成候选行动：普通走法（排序截断）+ 技能 + 复活 */
  function generateActions(st, level) {
    var acts = [];
    var all = XQ.allLegalMoves(st, "b").filter(function (m) {
      return !m.skill && !m.ally;
    });
    all.sort(function (a, b) {
      return moveOrderScore(st, b) - moveOrderScore(st, a);
    });
    var limit = level === "easy" ? 10 : level === "normal" ? 22 : 30;
    all.slice(0, limit).forEach(function (m) {
      var fn = function (fast) {
        return XQ.applyMove(st, m.from, m.to, { fast: fast });
      };
      fn.meta = { kind: "move" };
      acts.push(fn);
    });
    // 角色技能（根节点枚举）
    for (var r = 0; r < 10; r++) {
      for (var c = 0; c < 9; c++) {
        var p = st.board[XQ.idx(r, c)];
        if (!p || p.color !== "b" || !p.char) continue;
        try {
          XQ.skillMoves(st, r, c).forEach(function (m) {
            var from = { r: r, c: c };
            var to = { r: m.r, c: m.c };
            var tag = function (f, k) { f.meta = { kind: k, char: p.char }; return f; };
            if (p.char === "chuan") {
              acts.push(tag(function (fast) { return XQ.applySkill(st, from, to, { landing: "move", fast: fast }); }, "skill"));
              acts.push(tag(function (fast) { return XQ.applySkill(st, from, to, { landing: "stay", fast: fast }); }, "skill"));
            } else if (p.char === "ran") {
              acts.push(tag(function (fast) { return XQ.applySkill(st, from, to, { landing: "stay", fast: fast }); }, "skill"));
            } else if (p.char === "feng" || p.char === "si") {
              acts.push(tag(function (fast) { return XQ.applySkill(st, from, to, { landing: "move", fast: fast }); }, "skill"));
            } else if (p.char === "qing") {
              XQ.qingOptions(st, from, to).forEach(function (o) {
                acts.push(tag(function (fast) { return XQ.applySkill(st, from, to, { landing: "move", step: { r: o.r, c: o.c }, fast: fast }); }, "skill"));
              });
            } else if (p.char === "ya") {
              acts.push(tag(function (fast) { return XQ.applyStack(st, from, to, fast); }, "skill"));
            } else if (p.char === "ling") {
              acts.push(tag(function (fast) { return XQ.applyZeroStack(st, from, fast); }, "skill"));
            }
          });
          if (p.char === "ji") {
            XQ.jiCandidates(st, r, c).forEach(function (a) {
              XQ.jiOptions(st, { r: r, c: c }, a).forEach(function (o) {
                var jf = function (fast) { return XQ.applyJiSkill(st, { r: r, c: c }, a, { r: o.r, c: o.c }, fast); };
                jf.meta = { kind: "skill", char: "ji" };
                acts.push(jf);
              });
            });
          }
        } catch (e) { /* 忽略单个技能异常 */ }
      }
    }
    // 复活（最多 4 个：优先替换最弱的基础棋子）
    try {
      if (!XQ.isInCheck(st, "b") && !XQ.forcedYaActive(st, "b")) {
        var rc = XQ.reviveCandidates(st, "b");
        var rt = XQ.reviveTargets(st, "b").map(function (t) {
          var p2 = st.board[XQ.idx(t.r, t.c)];
          return { r: t.r, c: t.c, v: p2 ? pieceVal(p2) : 0 };
        }).sort(function (a, b) { return a.v - b.v; }).slice(0, 2);
        rc.slice(0, 2).forEach(function (cp) {
          rt.forEach(function (tg) {
            var rf = function (fast) { return XQ.applyRevive(st, cp.char, { r: tg.r, c: tg.c }, fast); };
            rf.meta = { kind: "revive", char: cp.char };
            acts.push(rf);
          });
        });
      }
    } catch (e) { /* 复活枚举异常忽略 */ }
    return acts;
  }

  // 行动评分：终局直接给极值；否则 = 局面评估 + 士象守宫 + 将军奖励 + 开局约束 - 风险折扣。
  // 风险折扣随难度递增（简单 0.25 / 普通 0.45 / 困难 0.55），困难档更保守。
  function scoreResult(res, level) {
    if (!res) return null;
    if (res.status === "draw") return 0;
    if (res.status === "black") return 10000000;
    if (res.status === "red") return -10000000;
    var s = evalState(res.state, "b") + guardScore(res.state);
    if (res.check) s += 16;
    // 开局：避免无谓的「乱打马/马深入」等低效进攻
    try {
      var hist = res.state.history || [];
      var last = hist[hist.length - 1];
      if (hist.length < 16 && last && last.color === "b") {
        var lp = res.state.board[XQ.idx(last.to.r, last.to.c)];
        if (lp && lp.type === "N" && last.to.r >= 5 && !last.capture) s -= 40; // 开局马深入且没吃到东西
        if (lp && lp.type === "N" && hist.length > 1) {
          var prev = hist[hist.length - 2];
          var prev2 = hist[hist.length - 3];
          if (prev && prev.color === "b" && prev.piece === "N" && prev2 && prev2.piece === "N") s -= 30;
        }
        if (last.piece === "P" && (last.to.c === 3 || last.to.c === 4 || last.to.c === 5)) s += 25; // 开局中路兵
      }
    } catch (e) { /* 忽略 */ }
    // 对方在我方走完后能立刻吃到的无根子（近似下一步）
    var risk = quickAttackScore(res.state, "b");
    if (level === "easy") s -= risk * 0.25;
    else if (level === "normal") s -= risk * 0.45;
    else s -= risk * 0.55;
    return s;
  }

  // 一层决策：先快速结算（skipReplies）给全部候选打分排序，
  // 再对靠前候选做完整结算复核（完整结算才会检查将死/困毙/技能杀将限制/和棋）；
  // 困难档再加一层：模拟对手最可能的吃子应手，取“我走后对手最佳应手”的最差值。
  function aiBest(st, level) {
    level = level || "normal";
    var acts = generateActions(st, level);
    if (!acts.length) return null;
    var scored = [];
    var noise = level === "easy" ? 260 : level === "normal" ? 6 : 3;
    acts.forEach(function (fn) {
      var res;
      try { res = fn(true); } catch (e) { return; }
      var sc = scoreResult(res, level);
      if (sc === null) return;
      sc += Math.random() * noise;
      scored.push({ fn: fn, score: sc });
    });
    if (!scored.length) return null;
    scored.sort(function (a, b) { return b.score - a.score; });
    // 对前若干候选做完整结算（可发现将死/技能限制/复活规则）
    var top = scored.slice(0, level === "hard" ? 14 : level === "normal" ? 10 : 5);
    var bestFn = scored[0].fn, bestScore = -1e18;
    top.forEach(function (item) {
      var res;
      try { res = item.fn(false); } catch (e) { return; }
      if (!res) return;
      var full = scoreResult(res, level);
      if (full === null) return;
      if (level === "hard" && (!res.status || res.status === "playing")) {
        // 困难：再算对手最佳吃子应手，取最差局面（两层评估）
        var opp = XQ.allLegalMoves(res.state, "r").filter(function (m) { return m.capture; }).slice(0, 8);
        var worst = null;
        for (var i = 0; i < opp.length; i++) {
          var r2 = XQ.applyMove(res.state, opp[i].from, opp[i].to, { fast: true });
          if (!r2) continue;
          var v2 = evalState(r2.state, "b") + guardScore(r2.state);
          if (worst === null || v2 < worst) worst = v2;
        }
        if (worst !== null) full = full * 0.45 + worst * 0.55;
      }
      if (full > bestScore) { bestScore = full; bestFn = item.fn; }
    });
    return bestFn;
  }

  // 周期性深搜：每隔 N 个 AI 回合做一次更宽的「我走 → 对手吃子应手」搜索，
  // 纠正快速评估看不到的兑子亏损。内部用 deadline 控制总时长，超时立即返回当前最优。
  /** 周期性深搜：困难每 3、普通每 5、简单每 7 个 AI 回合，对方最佳应手评估 */
  function periodicDeepSearch(st, level) {
    var myMoves = 0;
    st.history.forEach(function (m) { if (m && m.color === "b") myMoves++; });
    var period = level === "hard" ? 3 : level === "normal" ? 5 : 7;
    if (myMoves % period !== 0) return null;
    var deadline = Date.now() + AI_BUDGET[level] * 2;
    var acts = generateActions(st, level);
    if (!acts.length) return null;
    var scored = [];
    acts.forEach(function (fn) {
      var res;
      try { res = fn(true); } catch (e) { return; }
      var sc = scoreResult(res, level);
      if (sc === null) return;
      if (res.status && res.status !== "playing" && res.status !== "draw") sc = terminalScore(res);
      scored.push({ res: res, score: sc });
    });
    if (!scored.length) return null;
    scored.sort(function (a, b) { return b.score - a.score; });
    var width = level === "hard" ? 12 : level === "normal" ? 7 : 4;
    var best = scored[0].fn, bestS = -1e18;
    for (var i = 0; i < Math.min(scored.length, width); i++) {
      var item = scored[i];
      if (item.res.status && item.res.status !== "playing" && item.res.status !== "draw") return item.fn;
      var st2 = item.res.state;
      var oppLen = level === "hard" ? 8 : 6;
      var opp = XQ.allLegalMoves(st2, "r").filter(function (m) { return m.capture; }).slice(0, oppLen);
      var worst = item.score;
      for (var k = 0; k < opp.length; k++) {
        var r2 = XQ.applyMove(st2, opp[k].from, opp[k].to, { fast: true });
        if (!r2) continue;
        var v2 = scoreResult(r2, level);
        if (v2 === null) v2 = evalState(st2, "b");
        if (v2 < worst) worst = v2;
        if (Date.now() > deadline) break;
      }
      if (worst > bestS) { bestS = worst; best = item.fn; }
      if (Date.now() > deadline) break;
    }
    return best;
  }

  // 终局分数（深搜用）：胜 +1e7、负 -1e7、和棋 0。
  function terminalScore(res) {
    if (!res || !res.status) return 0;
    if (res.status === "draw") return 0;
    return res.status === "black" ? 10000000 : -10000000;
  }

  // 轮到黑方且是人机模式时，延迟 30ms 让 UI 先画出“电脑思考中…”，再执行 AI。
  function maybeAI() {
    if (mode !== "ai" || over) return;
    if (game.state.turn !== "b") return;
    aiBusy = true;
    setStatus("电脑思考中…", false);
    setTimeout(aiMove, 30);
  }

  // AI 一步棋的执行：
  //   1) 若有强制行动的鸦，必须先走鸦（取第一个合法落点）；
  //   2) 否则 periodicDeepSearch（若到周期）→ 不行再 aiBest；
  //   3) 任何异常/无候选时兜底随机走一步，保证对局能继续；
  //   4) 记录 window.__aiMs / window.__aiKind 供调试与计时。
  function aiMove() {
    aiBusy = false;
    if (mode !== "ai" || over || game.state.turn !== "b") return;
    var st = game.state;
    var res = null;
    var f = XQ.forcedYaActive(st, "b");
    if (f) {
      var tm = XQ.stackMoveTargets(st, f.r, f.c);
      if (tm.length) {
        snapshot();
        res = XQ.applyStackMove(st, { r: f.r, c: f.c }, tm[0]);
      }
    } else {
      var t0 = Date.now();
      var chosen = periodicDeepSearch(st, aiLevel) || aiBest(st, aiLevel);
      if (chosen) {
        try { res = chosen(false); } catch (e) { res = null; }
      }
      window.__aiMs = Date.now() - t0;
      if (chosen && chosen.meta) window.__aiKind = chosen.meta.kind + (chosen.meta.char ? ":" + chosen.meta.char : "");
    }
    if (!res) {
      var all = XQ.allLegalMoves(st, "b");
      if (all.length) {
        snapshot();
        var mv = all[Math.floor(Math.random() * all.length)];
        res = XQ.applyMove(st, mv.from, mv.to);
      }
    }
    if (res) finishAction(res);
  }

  // ---------------- 弹窗 / 状态 ----------------
  // 侧栏状态文案；danger=true 显示为红色加粗（将军/错误提示）。
  function setStatus(text, danger) {
    var el = $("statusText");
    el.textContent = text;
    el.className = danger ? "check" : "";
  }

  // 通用弹窗：标题 + 说明 + 按钮列表；按钮点击后先关弹窗再执行各自回调。
  function openAsk(title, message, options) {
    $("askTitle").textContent = title;
    $("askMessage").textContent = message;
    var host = $("askButtons");
    host.innerHTML = "";
    options.forEach(function (o) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = o.cls || "ghost";
      b.textContent = o.label;
      b.addEventListener("click", function () {
        closeAsk();
        o.run();
      });
      host.appendChild(b);
    });
    $("skillAsk").classList.remove("hidden");
  }

  // 关闭通用弹窗。
  function closeAsk() {
    var el = $("skillAsk");
    if (el) el.classList.add("hidden");
  }

  // ==========================================================================
  // 十、初始化与调试参数
  // ==========================================================================
  // ---------------- 初始化 ----------------
  // 按棋盘实际宽度设置棋子字号（CSS 变量 --pfont），缩放后字不溢出棋子。
  function fitFont() {
    var board = $("board");
    var w = board.clientWidth || 480;
    var pieceW = w * 0.079;
    board.style.setProperty("--pfont", Math.max(13, Math.round(pieceW * 0.56)) + "px");
  }

  // 初始化：生成选人面板、绑定按钮、挂“点空白取消选择”、监听窗口缩放，
  // 最后解析 URL 调试参数（参数清单见下方 try 块）。
  function init() {
    buildSetup();
    $("startBtn").addEventListener("click", startGame);
    $("randomBtn").addEventListener("click", randomPick);
    $("restartBtn").addEventListener("click", restart);
    $("overBtn").addEventListener("click", restart);
    $("undoBtn").addEventListener("click", undo);
    $("drawBtn").addEventListener("click", offerDraw);
    $("reviveBtn").addEventListener("click", openRevive);
    $("resignBtn").addEventListener("click", resign);
    $("placeDone").addEventListener("click", finishPlacement);
    $("board").addEventListener("click", function () {
      if (over || aiBusy) return;
      if (!$("skillAsk").classList.contains("hidden")) return;
      if (qingPreview) {
        cancelQing();
        return;
      }
      resetView();
      render();
    });
    window.addEventListener("resize", fitFont);
    fitFont();
    $("deadZone").innerHTML = '<div class="row"><span class="tag">暂无阵亡棋子</span></div>';

    // ---- URL 调试/截图参数（供截图与自动化测试使用）----
    //   pos=行,列,类型,颜色[,角色];...  直接构造局面；turn= r|b 指定行动方；
    //   dead=颜色,角色[,复活回合];...   死亡区种子；sel=行,列 预先选中一格；
    //   autostart=1&red=key:slot,...&black=...&noplace=1  跳过选人/摆盘直接开局；
    //   move= / ling= / ya= / stackmove= / ji= / revive=  开局后自动执行行动；
    //   ai=1&level=easy|normal|hard  人机模式（pos 模式下也让黑方立即思考）。
    try {
      var q = new URLSearchParams(location.search);
      // 自定义局面：pos=行,列,类型,颜色[,角色]，分号分隔多枚；turn 默认 r。
      var posStr = q.get("pos");
      if (posStr) {
        var board = new Array(90).fill(null);
        posStr.split(";").forEach(function (item) {
          var a = item.split(",");
          if (a.length >= 4) board[XQ.idx(+a[0], +a[1])] = XQ.makePiece(a[2], a[3], a[4] || null);
        });
        var turn = q.get("turn") || "r";
        game = {
          state: { board: board, turn: turn, moveNo: 1, history: [], captured: [], turnCount: turn === "b" ? { r: 1, b: 1 } : { r: 1, b: 0 } },
        };
        $("setup").classList.add("hidden");
        // 死亡区种子：dead=颜色,角色[,复活回合]，分号分隔（用于测试复活 UI）。
        var deadStr = q.get("dead");
        if (deadStr) {
          deadStr.split(";").forEach(function (item) {
            var a = item.split(",");
            var meta = XQ.CHAR_MAP[a[1]];
            if (!meta) return;
            var dp = XQ.makePiece(meta.type, a[0] === "b" ? "b" : "r", a[1]);
            dp.reviveAt = a.length > 2 ? parseInt(a[2], 10) : 0;
            game.state.captured.push(dp);
          });
        }
        // 预先选中某格（截图用），会一并算好普通/技能落点。
        var selStr = q.get("sel");
        if (selStr) {
          var sa = selStr.split(",");
          selected = { r: +sa[0], c: +sa[1] };
          var sp = game.state.board[XQ.idx(selected.r, selected.c)];
          if (sp) {
            legal = XQ.legalMovesFrom(game.state, selected.r, selected.c);
            skillLegal = XQ.skillMoves(game.state, selected.r, selected.c);
            jiCand = sp.char === "ji" && XQ.isSkillReady(game.state, sp) ? XQ.jiCandidates(game.state, selected.r, selected.c) : [];
          }
        }
        render();
        // 自动执行一个行动：kind ∈ ling/ya/move/stackmove/ji/revive，
        // 参数是逗号分隔的坐标（分号在调用处拆分）。
        var applyOne = function (kind, v) {
          var a = v.split(",").map(Number);
          var res = null;
          if (kind === "ling") {
            selected = { r: a[0], c: a[1] };
            res = XQ.applyZeroStack(game.state, selected);
          } else if (kind === "ya") {
            selected = { r: a[0], c: a[1] };
            res = XQ.applyStack(game.state, selected, { r: a[2], c: a[3] });
          } else if (kind === "move") {
            res = XQ.applyMove(game.state, { r: a[0], c: a[1] }, { r: a[2], c: a[3] });
          } else if (kind === "stackmove") {
            selected = { r: a[0], c: a[1] };
            res = XQ.applyStackMove(game.state, selected, { r: a[2], c: a[3] });
          } else if (kind === "ji") {
            selected = { r: a[0], c: a[1] };
            res = XQ.applyJiSkill(game.state, selected, { r: a[2], c: a[3] }, { r: a[4], c: a[5] });
          } else if (kind === "revive") {
            res = XQ.applyRevive(game.state, q.get("char") || "", { r: a[0], c: a[1] });
          }
          if (res) finishAction(res);
        };
        ["ling", "ya", "move", "stackmove", "ji", "revive"].forEach(function (kind) {
          var v = q.get(kind);
          if (!v) return;
          v.split(";").forEach(function (one) {
            applyOne(kind, one);
          });
        });
        // 自定义局面 + 人机：若当前轮到黑方，让 AI 立刻走一步（截图用）。
        if (q.get("ai") === "1") {
          mode = "ai";
          aiLevel = q.get("level") || "normal";
          if (game.state.turn === "b") setTimeout(maybeAI, 120);
        }
        return;
      }
      // 跳过选人直接开局：red/black（未指定时用 chars= 双方同选）格式 key:slot,key:slot。
      if (q.get("autostart") === "1") {
        var parseSide = function (str) {
          if (!str) return [];
          return str.split(",").filter(Boolean).map(function (item) {
            var parts = item.split(":");
            return { key: parts[0], slot: parts.length > 1 ? parseInt(parts[1], 10) : undefined };
          });
        };
        var red = parseSide(q.get("red") || q.get("chars"));
        var black = parseSide(q.get("black") || q.get("chars"));
        chosen = {
          r: red.filter(function (x) { return XQ.CHAR_MAP[x.key]; }),
          b: black.filter(function (x) { return XQ.CHAR_MAP[x.key]; }),
        };
        chosen.r.forEach(function (it) { if (typeof it.slot !== "number") it.slot = freeSlot("r", XQ.CHAR_MAP[it.key].type); });
        chosen.b.forEach(function (it) { if (typeof it.slot !== "number") it.slot = freeSlot("b", XQ.CHAR_MAP[it.key].type); });
        renderPicked();
        autoSkipPlace = q.get("noplace") === "1";
        $("aiMode").checked = q.get("ai") === "1";
        if (q.get("level")) $("aiLevel").value = q.get("level");
        startGame();
        // 开局后自动按顺序走若干净手：move=行,列-行,列;...。
        var mv = q.get("move");
        if (mv) {
          mv.split(";").forEach(function (item) {
            var pr = item.split("-");
            if (pr.length !== 2) return;
            var a = pr[0].split(","), b = pr[1].split(",");
            var res = XQ.applyMove(game.state, { r: +a[0], c: +a[1] }, { r: +b[0], c: +b[1] });
            if (res) finishAction(res);
          });
        }
      }
    } catch (e) {
      /* 忽略调试参数错误 */
    }
  }

  // 脚本在 </body> 前加载：DOM 已就绪则立即 init，否则等 DOMContentLoaded。
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
