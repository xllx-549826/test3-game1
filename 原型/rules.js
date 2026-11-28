/* 《test3》原型 · 规则引擎（纯逻辑，不依赖 DOM）
 * ============================================================================
 * 【模块定位】
 *   中国象棋变体「test3」的全部规则与结算逻辑：走法生成、将军/照面判定、8 个角色技能、
 *   叠子（鸦/零）、复活、回合流转、胜负与和棋判定。
 *   本文件不碰 DOM，可在浏览器与 Node 中运行：
 *     - 浏览器：index.html 先加载 rules.js 再加载 ui.js，本文件挂到 window.XQ；
 *     - Node：tests/test_rules.js 用 require() 直接引用，跑规则单测。
 *   对外接口 = 文件末尾 return 的对象（见「十、导出接口」）。ui.js 只调用这些接口，
 *   不直接改 state；所有行动函数都返回「新 state」，不原地修改传入局面。
 *
 * 【棋盘与坐标】
 *   9 列 × 10 行；board 是一维数组，下标 idx(r,c) = r*9 + c。
 *   r=0 是黑方底线（屏幕上方），r=9 是红方底线（屏幕下方）；c=0 是屏幕最左列。
 *   红方"前" = r 减小（-1），黑方"前" = r 增大（+1）。
 *   九宫：c∈[3,5]，黑方 r∈[0,2]、红方 r∈[7,9]；己方半场：红方 r>=5、黑方 r<=4。
 *
 * 【棋子类型】
 *   K 帅/将  A 士/仕  B 相/象  N 马  R 车  C 炮  P 兵/卒
 *   8 个角色沿用所属兵种的被动走法，另带主动技能：
 *   川(兵) 零(兵) 染(炮) 丝(炮) 枫(车) 青(车) 骥(马) 鸦(马)，元数据见下方 CHARACTERS。
 *
 * 【棋子对象 piece 字段】
 *   id          唯一序号（调试用）；type K/A/B/N/R/C/P；color 'r'|'b'
 *   char        角色 key（川/零/…），基础棋子为 null；text 是显示字（红黑不同字）
 *   readyTurn   技能可用的最早「己方回合序号」：turnCount[color] >= readyTurn 即可用
 *   skillCd     技能冷却基数（回合数）；枫的冷却按越子数动态计算，以 applySkill 结果为准
 *   blockedTurn 染专用：等于某个己方回合序号时，染在该回合不能行动
 *   reviveUsed / reviveAt  角色是否已复活过 / 可复活的最早己方回合序号
 *   liftedTurn / pendingReturn  鸦专用：强制限制被解除的回合 / 原格被占时等待返回
 *   under       鸦叠子时的下层棋子（休眠）；carry 零承载的棋子（休眠、不占格）
 *   stackOrigin / mustMove  鸦叠子前的原格 / 下一己方回合必须行动
 *
 * 【局面 state 字段】
 *   board 90 格数组；turn 'r'|'b' 当前行动方；moveNo 步数（界面/记录用）
 *   history 行动记录（UI 显示、AI 判断开局、最近一步高亮）
 *   captured 死亡区（被吃棋子，含叠子同死；复活的候选来源）
 *   turnCount {r,b} 各自「己方回合序号」：初始 r=1、b=0，每次换边给新行动方 +1
 *   reviveUsed {color|char:true} 局面级复活记录（悔棋回滚后仍能防重复复活）
 *   posHistory 局面指纹数组（三次重复判定）；idlePlies 无吃子半回合计数（自然限着）
 *   checkStreak {r,b} 连续将军计数（长将判负）
 *
 * 【数据流】
 *   createInitialState → ui.js 选中棋子后调用 legalMovesFrom / skillMoves 出提示
 *   → 玩家/AI 选择后调用 applyMove / applySkill / applyStack / applyStackMove /
 *     applyJiSkill / applyZeroStack / applyRevive
 *   → 内部统一 cloneState 后交给 finishTurn 结算：endOfOwnTurn（零落地、鸦重试返回）
 *     → 换边并累加 turnCount → beginTurn（应将/强制鸦）→ 统计对方应手（将死/困毙）
 *     → 自然限着 / 长将 / 三次重复 → 返回
 *     {state, captured, check, status, drawReason, ...}
 *
 * 【约定】
 *   pseudoMoves / pseudoAttacks 是「伪合法」：只按棋子走法生成，不校验己方被将军；
 *   legalMovesFrom / allLegalMoves 在其上过滤「不能送将、不能帅将照面」。
 *   apply* 系列在规则不满足时返回 null；成功时返回新局面，传入的 s 保持不变。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.XQ = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var COLS = 9,
    ROWS = 10;

  // ==========================================================================
  // 一、角色元数据、棋盘常量与棋子/局面工厂
  // ==========================================================================
  // CHARACTERS 是 8 个角色的唯一数据源：key 是内部标识；type 决定继承哪种兵种的
  // 走法与选人槽位；cd 是技能冷却基数（枫按越子数动态计算）；
  // power/tol/mob 只用于选人卡展示与 AI 的粗略角色估值；brief 是技能简介文案。
  var CHARACTERS = [
    { key: "chuan", name: "川", type: "P", category: "兵/卒", skill: "长枪贯穿", cd: 3, power: 4, ops: 4, tol: 4, mob: 4,
      brief: "正前方 1~2 格可贯穿中间棋子吃子；吃子后可选原地/前进。隔子击杀与突进威胁强，注意吃子后的站位。" },
    { key: "ling", name: "零", type: "P", category: "兵/卒", skill: "可视零界", cd: 3, power: 3, ops: 2, tol: 3, mob: 2,
      brief: "把正前方一格己方棋子叠到身上（载子休眠），之后带子移动；落点正前方须为空，移动/回合末落地。节奏偏慢、操作复杂。" },
    { key: "ran", name: "染", type: "C", category: "炮", skill: "万花丛中过", cd: 4, power: 4, ops: 3, tol: 4, mob: 2,
      brief: "炮吃子时可原地不动完成吃子；但下一己方回合不能行动染。无伤换子、关键位置压制强。" },
    { key: "si", name: "丝", type: "C", category: "炮", skill: "破长空", cd: 4, power: 4, ops: 3, tol: 4, mob: 4,
      brief: "与目标同线且中间无子时按车吃（进 CD 4）；隔 1 子时按炮吃（不进 CD）。直线无阻挡时威胁极大。" },
    { key: "feng", name: "枫", type: "R", category: "车", skill: "越障", cd: 0, power: 4, ops: 4, tol: 3, mob: 4,
      brief: "移动时可穿过己方棋子，落点必须为空；CD 按越子数 2/3/4。机动性极高，适合穿插与救子，但吃子不能越。" },
    { key: "qing", name: "青", type: "R", category: "车", skill: "青冥剑术", cd: 4, power: 5, ops: 4, tol: 4, mob: 4,
      brief: "车吃子后可再退一格（原路/己方二选一），退格处有敌子可再吃。两段作战、可打可退，综合强度最高。" },
    { key: "ji", name: "骥", type: "N", category: "马", skill: "列阵", cd: 3, power: 4, ops: 4, tol: 3, mob: 3,
      brief: "把斜邻己方棋子移到相邻正交格（可吃子），骥自身不动；相不过河、士不出宫。强在挪子成势、解围。" },
    { key: "ya", name: "鸦", type: "N", category: "马", skill: "马踏山河", cd: 2, power: 3, ops: 3, tol: 2, mob: 3,
      brief: "叠到日字落点己方棋子上；下一己方回合只能动鸦且无视蹩马腿；无路自动返回，被吃两子同死。爆发有代价。" },
  ];

  // key → 角色元数据的索引表，makePiece / UI / AI 都从这里取角色信息
  var CHAR_MAP = {};
  CHARACTERS.forEach(function (c) {
    CHAR_MAP[c.key] = c;
  });

  // 角色替换「同类基础棋子」时的默认槽位：SLOTS 给出该兵种在底线上的候选列号，
  // slotPos 再把槽位换算成具体行（红方在下、黑方在上；炮与兵各差 3 行）。
  // 各兵种在初始布局中的位置（按“替换同类基础棋子”的默认顺序）
  var SLOTS = {
    P: [0, 2, 4, 6, 8],
    C: [1, 7],
    R: [0, 8],
    N: [1, 7],
  };
  // 槽位 → 坐标：只对 P/C/R/N 有效（帅/士/相不可替换，因此没有槽位表）。
  function slotPos(type, color, i) {
    var col = SLOTS[type][i];
    if (col === undefined) return null;
    var row;
    if (type === "P") row = color === "r" ? 6 : 3;
    else if (type === "C") row = color === "r" ? 7 : 2;
    else row = color === "r" ? 9 : 0;
    return { r: row, c: col };
  }

  // 显示用字：红黑双方对同兵种用不同汉字（帅/将、相/象、仕/士、兵/卒）
  var NAME = {
    r: { K: "帅", A: "仕", B: "相", N: "马", R: "车", C: "炮", P: "兵" },
    b: { K: "将", A: "士", B: "象", N: "马", R: "车", C: "炮", P: "卒" },
  };

  // 坐标工具组：idx 一维下标 ⇄ (r,c)；inBoard 越界判断；inPalace 九宫；
  // ownHalf 是否在己方半场——相的过河限制、零的载子限制、复活的落点都依赖它。
  function idx(r, c) {
    return r * COLS + c;
  }
  function inBoard(r, c) {
    return r >= 0 && r < ROWS && c >= 0 && c < COLS;
  }
  function inPalace(r, c) {
    if (c < 3 || c > 5) return false;
    return (r >= 0 && r <= 2) || (r >= 7 && r <= 9);
  }
  function ownHalf(r, color) {
    return color === "r" ? r >= 5 : r <= 4;
  }

  // 棋子工厂：创建一枚棋子对象（字段含义见文件头）。带 charKey 时换上角色名，
  // 并把 skillCd 初始化为该角色的冷却基数；readyTurn 由局面/行动函数按回合改写。
  // id 单调递增，只用于调试和对象识别（UI 用 id 分辨“本回合是否动过这只零”）。
  var stateSeq = 0;
  function makePiece(type, color, charKey) {
    var p = {
      id: "p" + ++stateSeq,
      type: type,
      color: color,
      char: null,
      text: NAME[color][type],
      readyTurn: 0, // 技能可用的最早「己方回合序号」
      skillCd: 0,
      blockedTurn: -1, // 染：该己方回合内不能行动
      reviveUsed: false, // 角色是否已用掉复活
      reviveAt: 0, // 可复活的最早己方回合
      liftedTurn: -1, // 鸦：该己方回合强制限制被解除
      pendingReturn: false, // 鸦：原格被占、等待返回
    };
    if (charKey) {
      p.char = charKey;
      p.text = CHAR_MAP[charKey].name;
      p.skillCd = CHAR_MAP[charKey].cd || 0;
    }
    return p;
  }

  // 初始局面 = 标准象棋摆法 + 角色替换。chars 支持两种写法：
  //   1) ["chuan","ya"]                —— 双方镜像使用同一组角色，按兵种默认槽位落位；
  //   2) { r:[{key,slot}], b:[...] }  —— 双方各选各的，slot 指定替换该兵种的第几个位置。
  // 角色初始 readyTurn = 4：开局全部技能进入 3 个己方回合冷却，第 4 个己方回合起可用。
  /** 生成初始局面。
   * chars 支持：1) key 数组（双方镜像、自动槽位）；2) { r: [{key, slot}], b: [...] } */
  function createInitialState(chars) {
    var board = new Array(ROWS * COLS).fill(null);
    var plan = { r: [], b: [] };
    if (Array.isArray(chars)) {
      (chars || []).slice(0, 5).forEach(function (key) {
        plan.r.push({ key: key });
        plan.b.push({ key: key });
      });
    } else if (chars) {
      ["r", "b"].forEach(function (color) {
        (chars[color] || []).slice(0, 5).forEach(function (item) {
          plan[color].push(typeof item === "string" ? { key: item } : item);
        });
      });
    }

    // 每个角色分配槽位（未指定时按顺序占用该兵种的默认槽位）
    var charAt = {}; // "color|r,c" -> key
    ["r", "b"].forEach(function (color) {
      var used = { P: 0, C: 0, R: 0, N: 0 };
      plan[color].forEach(function (item) {
        var meta = CHAR_MAP[item.key];
        if (!meta) return;
        var type = meta.type;
        var slot = typeof item.slot === "number" ? item.slot : used[type];
        var pos = slotPos(type, color, slot);
        if (!pos) return;
        charAt[color + "|" + pos.r + "," + pos.c] = item.key;
        used[type] = Math.max(used[type], slot + 1);
      });
    });

    // 黑方（[行, 列]，行 0 为黑方底线）
    place(board, "b", "R", [[0, 0], [0, 8]]);
    place(board, "b", "N", [[0, 1], [0, 7]]);
    place(board, "b", "B", [[0, 2], [0, 6]]);
    place(board, "b", "A", [[0, 3], [0, 5]]);
    place(board, "b", "K", [[0, 4]]);
    place(board, "b", "C", [[2, 1], [2, 7]]);
    place(board, "b", "P", [[3, 0], [3, 2], [3, 4], [3, 6], [3, 8]]);
    // 红方（行 9 为红方底线）
    place(board, "r", "R", [[9, 0], [9, 8]]);
    place(board, "r", "N", [[9, 1], [9, 7]]);
    place(board, "r", "B", [[9, 2], [9, 6]]);
    place(board, "r", "A", [[9, 3], [9, 5]]);
    place(board, "r", "K", [[9, 4]]);
    place(board, "r", "C", [[7, 1], [7, 7]]);
    place(board, "r", "P", [[6, 0], [6, 2], [6, 4], [6, 6], [6, 8]]);

    // 摆一枚子：该格若在 charAt 里登记了角色则换成角色（并给开局冷却），否则为普通棋子。
    function place(bd, color, type, list) {
      list.forEach(function (rc) {
        var r = rc[0], c = rc[1];
        var key = charAt[color + "|" + r + "," + c] || null;
        var p = makePiece(type, color, key);
        if (key) p.readyTurn = 4; // 开局全角色技能进入 3 回合冷却（第 4 个己方回合起可用）
        bd[idx(r, c)] = p;
      });
    }

    return {
      board: board, turn: "r", moveNo: 1, history: [], captured: [],
      turnCount: { r: 1, b: 0 }, reviveUsed: {},
      posHistory: [], idlePlies: 0, checkStreak: { r: 0, b: 0 },
    };
  }

  // 深拷贝一局：board 每格浅拷贝，历史/死亡区复制，其余字段逐项复制。
  // 注意 under / carry 里的嵌套棋子对象在拷贝间共享引用——规则函数只做「整格替换/置空」，
  // 不会就地修改嵌套棋子，因此共享是安全的；若以后要就地改嵌套棋子，需在这里深拷。
  function cloneState(s) {
    return {
      board: s.board.map(function (p) {
        return p ? Object.assign({}, p) : null;
      }),
      turn: s.turn,
      moveNo: s.moveNo,
      history: s.history.slice(),
      captured: s.captured.map(function (p) {
        return Object.assign({}, p);
      }),
      turnCount: { r: s.turnCount.r, b: s.turnCount.b },
      reviveUsed: Object.assign({}, s.reviveUsed || {}),
      posHistory: (s.posHistory || []).slice(),
      idlePlies: s.idlePlies || 0,
      checkStreak: Object.assign({ r: 0, b: 0 }, s.checkStreak || {}),
    };
  }

  // 局面指纹：把行动方、每个有子格的 (坐标,颜色,类型,角色,技能就绪回合,染的封锁回合,
  // 叠子/载子类型) 串成字符串，用于三次重复判定。
  // 有意不含 history / turnCount / 死亡区：同一棋形换了轮次或冷却不算重复。
  /** 局面指纹（含行动方、冷却、叠子状态） */
  function positionKey(s) {
    var parts = [s.turn];
    for (var r = 0; r < ROWS; r++)
      for (var c = 0; c < COLS; c++) {
        var p = s.board[idx(r, c)];
        if (!p) continue;
        parts.push(r + "," + c + ":" + p.color + p.type + (p.char || "") + ":" + (p.readyTurn || 0) + ":" + (p.blockedTurn || -1) +
          (p.under ? "u" + p.under.color + p.under.type : "") + (p.carry ? "c" + p.carry.color + p.carry.type : ""));
      }
    return parts.join("|");
  }

  // 取子：越界返回 null（大量判定依赖这一约定）
  function at(s, r, c) {
    if (!inBoard(r, c)) return null;
    return s.board[idx(r, c)];
  }

  // 进死亡区：被吃棋子若带叠子/载子则两子同死（一起进 captured）。
  // 角色阵亡时记录复活时间：reviveAt = 当前己方回合序号 + 3，
  // 即阵亡后先空过下一个己方回合、再等 2 个完整己方回合，第 3 个己方回合可复活。
  /** 记录被吃棋子；叠子/载子同死 */
  function pushCaptured(ns, tgt) {
    if (!tgt) return;
    var list = [tgt];
    if (tgt.under) list.push(tgt.under); // B 型叠子：下层同死
    if (tgt.carry) list.push(tgt.carry); // 零的载子同死
    list.forEach(function (p) {
      ns.captured.push(p);
      if (p.char) {
        // 角色阵亡：自阵亡后的下一个己方回合起，2 个己方回合等待，第 3 个己方回合可复活
        p.reviveAt = (ns.turnCount[p.color] || 0) + 3;
      }
    });
  }

  // 简单位移工具（当前未使用，保留给规则扩展）
  function step(r, c, dr, dc) {
    return { r: r + dr, c: c + dc };
  }

  // ==========================================================================
  // 二、基础走法生成
  // ==========================================================================
  // pseudoMoves 只实现各兵种的运动规则，是「伪合法」的；是否送将由上层 legalMovesFrom 过滤。
  // 返回 [{r,c,capture}]：capture 表示该格有敌子（可吃）；己方棋子所在格永远不生成。
  /** 单枚棋子的“伪合法”走法（不检查己方被将）。 */
  function pseudoMoves(s, r, c) {
    var p = at(s, r, c);
    if (!p) return [];
    var out = [];
    var enemy = p.color === "r" ? "b" : "r";
    var i, t;

    function push(rr, cc) {
      if (!inBoard(rr, cc)) return;
      t = at(s, rr, cc);
      if (t && t.color === p.color) return;
      out.push({ r: rr, c: cc, capture: !!t });
    }

    function slide(dr, dc) {
      var rr = r + dr, cc = c + dc;
      while (inBoard(rr, cc)) {
        t = at(s, rr, cc);
        if (!t) out.push({ r: rr, c: cc, capture: false });
        else {
          if (t.color === enemy) out.push({ r: rr, c: cc, capture: true });
          break;
        }
        rr += dr;
        cc += dc;
      }
    }

    switch (p.type) {
      // 帅/将：九宫内上下左右一步
      case "K":
        [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
          var rr = r + d[0], cc = c + d[1];
          if (inPalace(rr, cc)) push(rr, cc);
        });
        break;
      // 士/仕：九宫内斜走一步
      case "A":
        [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(function (d) {
          var rr = r + d[0], cc = c + d[1];
          if (inPalace(rr, cc)) push(rr, cc);
        });
        break;
      // 相/象：田字对角（走两次斜步）；「塞象眼」= 田字中心 (r±1,c±1) 有子即被挡；
      // 且落点必须在己方半场（相不过河）。
      case "B":
        [[2, 2], [2, -2], [-2, 2], [-2, -2]].forEach(function (d) {
          var rr = r + d[0], cc = c + d[1];
          if (!inBoard(rr, cc)) return;
          var eye = at(s, r + d[0] / 2, c + d[1] / 2);
          if (eye) return;
          if (!ownHalf(rr, p.color)) return;
          push(rr, cc);
        });
        break;
      // 马：日字八向；「蹩马腿」= 长边方向的第一格（数组里的 m[2],m[3]）有子即被挡。
      case "N":
        [
          [-2, -1, -1, 0], [-2, 1, -1, 0], [2, -1, 1, 0], [2, 1, 1, 0],
          [-1, -2, 0, -1], [1, -2, 0, -1], [-1, 2, 0, 1], [1, 2, 0, 1],
        ].forEach(function (m) {
          var rr = r + m[0], cc = c + m[1];
          var leg = at(s, r + m[2], c + m[3]);
          if (leg) return;
          push(rr, cc);
        });
        break;
      // 车：四方向滑行，遇子即停；敌子可吃、己方子挡路
      case "R":
        [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
          slide(d[0], d[1]);
        });
        break;
      // 炮：无「炮架」时同车（只走空格）；越过恰好一枚棋子（炮架）后，吃遇到的第一个敌子。
      // 炮架可以是任意一方的棋子，己方棋子能当架但不能当目标。
      case "C":
        [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
          var rr = r + d[0], cc = c + d[1];
          var screen = false;
          while (inBoard(rr, cc)) {
            t = at(s, rr, cc);
            if (!screen) {
              if (!t) out.push({ r: rr, c: cc, capture: false });
              else screen = true;
            } else {
              if (t) {
                if (t.color === enemy) out.push({ r: rr, c: cc, capture: true });
                break;
              }
            }
            rr += d[0];
            cc += d[1];
          }
        });
        break;
      // 兵/卒：向前一步（红 -1 行 / 黑 +1 行）；过河后加左右横走（底线也可横走）。
      // 角色「零」过河后额外获得两个前斜格（可走可吃，计入击杀范围）。
      case "P":
        var forward = p.color === "r" ? -1 : 1;
        push(r + forward, c);
        if (!ownHalf(r, p.color)) {
          push(r, c - 1);
          push(r, c + 1);
          if (p.char === "ling") {
            // 零过河后额外获得两个前斜格（可移动可吃子，计入可击杀范围）
            push(r + forward, c - 1);
            push(r + forward, c + 1);
          }
        }
        break;
    }
    return out;
  }

  // 将/帅定位与「帅将照面」：同列且中间无子 → 违规。isInCheck 会把照面视为被将军。
  function findKing(s, color) {
    for (var r = 0; r < ROWS; r++)
      for (var c = 0; c < COLS; c++) {
        var p = s.board[idx(r, c)];
        if (p && p.type === "K" && p.color === color) return { r: r, c: c };
      }
    return null;
  }

  function kingsFacing(s) {
    var rk = findKing(s, "r"), bk = findKing(s, "b");
    if (!rk || !bk || rk.c !== bk.c) return false;
    var lo = Math.min(rk.r, bk.r), hi = Math.max(rk.r, bk.r);
    for (var r = lo + 1; r < hi; r++) if (s.board[idx(r, rk.c)]) return false;
    return true;
  }

  // ==========================================================================
  // 三、将军判定、攻击范围与技能就绪
  // ==========================================================================
  /** 技能是否就绪（冷却已过） */
  function isSkillReady(s, p) {
    return !!(p && p.char && s.turnCount[p.color] >= p.readyTurn);
  }

  // 技能给「将军/攻击范围」带来的额外覆盖格（只算威胁，不算真正可执行的行动）：
  //   川：正前方 1~2 格（可贯穿中间棋子）；
  //   丝：技能就绪时四条直线无阻挡（等同车）——此时它具备车式吃子能力；
  // 其他角色的技能是移动/叠子，或走法已包含在伪走法里，不额外计算。
  /** 技能覆盖的格子（用于将军判定，不看合法性） */
  function skillAttackSquares(s, p, r, c) {
    var out = [];
    if (!p || !p.char || !isSkillReady(s, p)) return out;
    if (p.char === "chuan") {
      var dir = p.color === "r" ? -1 : 1;
      [1, 2].forEach(function (d) {
        var rr = r + dir * d;
        if (inBoard(rr, c)) out.push({ r: rr, c: c });
      });
    } else if (p.char === "si") {
      // 破长空就绪时，丝沿四条直线无阻挡地攻击（等同车）
      [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
        var rr = r + d[0], cc = c + d[1];
        while (inBoard(rr, cc)) {
          out.push({ r: rr, c: cc });
          if (at(s, rr, cc)) break;
          rr += d[0];
          cc += d[1];
        }
      });
    }
    return out;
  }

  // 伪攻击格 = 基础走法落点 + 技能覆盖格。用于：将军判定、UI 危险提示、AI 悬子估值。
  // 染在「被封锁的己方回合」到来之前不构成任何威胁（技能代价），这里单独短路。
  /** 伪攻击格 = 基础走法 + 技能覆盖格 */
  function pseudoAttacks(s, r, c) {
    var p = at(s, r, c);
    if (!p) return [];
    // 染：封锁期（尚未轮到自己完成那个被封锁的回合）不构成可击杀范围
    if (p.blockedTurn >= 0 && s.turnCount[p.color] < p.blockedTurn) return [];
    var out = pseudoMoves(s, r, c).map(function (m) {
      return { r: m.r, c: m.c };
    });
    return out.concat(skillAttackSquares(s, p, r, c));
  }

  // -------------------------------------------------------------------------
  // 青 · 青冥剑术：车吃子后再退一格（两段式技能的第二段）
  // -------------------------------------------------------------------------
  /** 青·青冥剑术：吃子后可退一格的合法落点
   *  from = 青吃子前位置，to = 被吃棋子位置
   *  返回 [{r,c,dir:'origin'|'home',capture}]，两方向指向同一格时去重 */
  function qingOptions(s, from, to) {
    var p = at(s, from.r, from.c);
    if (!p || p.char !== "qing") return [];
    // 两个候选退格方向：A = 沿吃子方向原路退回（起点格已让出，允许返回）；
    // B = 朝己方底线退一格（红方 +1 行 / 黑方 -1 行）。
    var dirA = { r: Math.sign(from.r - to.r), c: Math.sign(from.c - to.c) };
    var dirB = p.color === "r" ? { r: 1, c: 0 } : { r: -1, c: 0 };
    var res = [];
    [
      { d: dirA, key: "origin" },
      { d: dirB, key: "home" },
    ].forEach(function (item) {
      var rr = to.r + item.d.r;
      var cc = to.c + item.d.c;
      if (!inBoard(rr, cc)) return;
      var isOrigin = rr === from.r && cc === from.c; // 青自己占着的起点，吃子后会空出来
      var t = at(s, rr, cc);
      if (t && t.color === p.color && !isOrigin) return; // 己方棋子挡住
      if (t && t.type === "K") return; // 帅/将不可被吃
      if (
        res.some(function (x) {
          return x.r === rr && x.c === cc;
        })
      )
        return; // 去重
      res.push({ r: rr, c: cc, dir: item.key, capture: !!t });
    });
    return res;
  }

  // -------------------------------------------------------------------------
  // 骥 · 列阵：把斜邻友军沿一条边挪到相邻正交格（骥自身不动）
  // 几何：友军相对骥的偏移是 (±1,±1)，落点 = (骥行+dx, 骥列) 或 (骥行, 骥列+dy)；
  // 地域限制沿用被移动棋子自己的兵种：相不过河、士不出九宫；不能吃将、不能落己方子。
  // -------------------------------------------------------------------------
  /** 骥·列阵：落点是否适格（地域限制：相不过河、士不出宫；帅/将不可被吃） */
  function jiDestOk(piece, s, dst) {
    var t = at(s, dst.r, dst.c);
    if (t && t.color === piece.color) return false;
    if (t && t.type === "K") return false;
    if (piece.type === "B") return ownHalf(dst.r, piece.color);
    if (piece.type === "A") {
      if (!inPalace(dst.r, dst.c)) return false;
      return piece.color === "r" ? dst.r >= 7 : dst.r <= 2;
    }
    return true;
  }

  /** 骥·列阵：可选的两个正交落点 */
  function jiOptions(s, jp, ap) {
    var ji = at(s, jp.r, jp.c);
    var ally = at(s, ap.r, ap.c);
    if (!ji || !ally || ally.color !== ji.color || ally.type === "K") return [];
    var dx = ap.r - jp.r;
    var dy = ap.c - jp.c;
    if (Math.abs(dx) !== 1 || Math.abs(dy) !== 1) return [];
    var res = [];
    [
      { r: jp.r + dx, c: jp.c },
      { r: jp.r, c: jp.c + dy },
    ].forEach(function (dst) {
      if (!inBoard(dst.r, dst.c)) return;
      if (
        res.some(function (x) {
          return x.r === dst.r && x.c === dst.c;
        })
      )
        return;
      if (!jiDestOk(ally, s, dst)) return;
      var t = at(s, dst.r, dst.c);
      res.push({ r: dst.r, c: dst.c, capture: !!t });
    });
    return res;
  }

  /** 骥·列阵：可选的斜邻己方棋子 */
  function jiCandidates(s, r, c) {
    var ji = at(s, r, c);
    if (!ji || ji.char !== "ji") return [];
    var res = [];
    [
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1],
    ].forEach(function (d) {
      var ar = r + d[0];
      var ac = c + d[1];
      if (!inBoard(ar, ac)) return;
      var ally = at(s, ar, ac);
      if (!ally || ally.color !== ji.color) return;
      if (ally.type === "K") return;
      // 友军一个合法落点都没有时不作为候选，避免玩家点了没反应
      if (jiOptions(s, { r: r, c: c }, { r: ar, c: ac }).length === 0) return;
      res.push({ r: ar, c: ac });
    });
    return res;
  }

  // 列阵结算：只挪友军、骥不动；吃子照常进死亡区；只校验「最终局面是否被将军」
  //（按被移动友军的颜色查）；骥的冷却从自身 skillCd 起算；history 里记 movedBy（骥的位置）
  // 供 UI 显示和上一步高亮。
  /** 发动列阵：把 ap 处的己方棋子移到 dst */
  function applyJiSkill(s, jp, ap, dst, fast) {
    var ji = at(s, jp.r, jp.c);
    var ally = at(s, ap.r, ap.c);
    if (!ji || ji.char !== "ji" || !ally) return null;
    var valid = jiOptions(s, jp, ap).some(function (x) {
      return x.r === dst.r && x.c === dst.c;
    });
    if (!valid) return null;
    var ns = cloneState(s);
    var mv = ns.board[idx(ap.r, ap.c)];
    var target = ns.board[idx(dst.r, dst.c)];
    ns.board[idx(dst.r, dst.c)] = mv;
    ns.board[idx(ap.r, ap.c)] = null;
    pushCaptured(ns, target);
    if (isInCheck(ns, mv.color)) return null; // 只校验最终局面
    var jiP = ns.board[idx(jp.r, jp.c)];
    jiP.readyTurn = ns.turnCount[jiP.color] + jiP.skillCd + 1;
    ns.history.push({
      from: { r: ap.r, c: ap.c },
      to: { r: dst.r, c: dst.c },
      piece: mv.type,
      color: mv.color,
      capture: target ? target.text : null,
      skill: "ji",
      landing: true,
      movedBy: { r: jp.r, c: jp.c },
    });
    var out = finishTurn(ns, jiP.color, jiP, fast);
    if (skillMateBlocked(s, at(s, jp.r, jp.c), out)) return null;
    out.captured = target;
    return out;
  }

  // ==========================================================================
  // 四、角色技能：目标生成与结算
  // ==========================================================================
  /** 当前可发动的技能目标（按角色分派；只在轮到该方且技能就绪时返回）。
   *  返回项统一带 {r,c,type:'skill',capture,char,landing}：
   *    landing='move'     发动后棋子移动到目标格（丝/枫/青/鸦/零）
   *    landing='stay'     发动后原地不动（染固定；川可选）
   *    landing='optional' 由 UI 或 opts.landing 决定（川）
   *  各角色的目标含义见下方分支注释。 */
  function skillMoves(s, r, c) {
    var p = at(s, r, c);
    if (!p || !p.char || p.color !== s.turn || !isSkillReady(s, p)) return [];
    if (p.blockedTurn === s.turnCount[s.turn]) return [];
    var out = [];
    // 川：正前方 1~2 格，只要目标格有敌子（非将）即可发动，中间棋子被「贯穿」；
    // 吃子后原地还是前进，由 landing 决定（UI 会弹二选一）。
    if (p.char === "chuan") {
      var dir = p.color === "r" ? -1 : 1;
      [1, 2].forEach(function (d) {
        var rr = r + dir * d;
        if (!inBoard(rr, c)) return;
        var t = at(s, rr, c);
        if (t && t.color !== p.color && t.type !== "K") {
          out.push({ r: rr, c: c, type: "skill", capture: true, char: p.char, landing: "optional" });
        }
      });
    } else if (p.char === "ran") {
      // 染：按炮的吃法（隔 1 子）可以吃到的目标，发动技能时不落点
      pseudoMoves(s, r, c).forEach(function (m) {
        if (!m.capture) return;
        var t = at(s, m.r, m.c);
        if (t && t.type !== "K") {
          out.push({ r: m.r, c: m.c, type: "skill", capture: true, char: p.char, landing: "stay" });
        }
      });
    } else if (p.char === "si") {
      // 丝：直线中间无任何棋子时按车的方式吃子（需发动技能）
      [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
        var rr = r + d[0], cc = c + d[1];
        while (inBoard(rr, cc)) {
          var t = at(s, rr, cc);
          if (!t) {
            rr += d[0];
            cc += d[1];
            continue;
          }
          if (t.color !== p.color && t.type !== "K") {
            out.push({ r: rr, c: cc, type: "skill", capture: true, char: p.char, landing: "move" });
          }
          break;
        }
      });
    } else if (p.char === "feng") {
      // 枫：移动时穿过己方棋子（不吃子），落点必须为空；越过数量决定 CD
      [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
        var rr = r + d[0], cc = c + d[1];
        var crossed = 0;
        while (inBoard(rr, cc)) {
          var t = at(s, rr, cc);
          if (!t) {
            if (crossed > 0) {
              out.push({
                r: rr,
                c: cc,
                type: "skill",
                capture: false,
                char: p.char,
                crossed: crossed,
                landing: "move",
              });
            }
          } else if (t.color === p.color) {
            crossed++;
          } else {
            break; // 敌方棋子阻挡，不能越过
          }
          rr += d[0];
          cc += d[1];
        }
      });
    } else if (p.char === "qing") {
      // 青：按车吃子后可以再退一格（第二段落点由 qingOptions 决定）
      pseudoMoves(s, r, c).forEach(function (m) {
        if (!m.capture) return;
        var t = at(s, m.r, m.c);
        if (!t || t.type === "K") return;
        if (qingOptions(s, { r: r, c: c }, { r: m.r, c: m.c }).length === 0) return;
        out.push({ r: m.r, c: m.c, type: "skill", capture: true, char: p.char, landing: "move", second: true });
      });
    } else if (p.char === "ya") {
      // 鸦：叠到日字落点的己方棋子身上
      stackTargets(s, r, c).forEach(function (m) {
        out.push(m);
      });
    } else if (p.char === "ling") {
      // 零：把正前方一格的己方棋子叠到身上
      zeroTargets(s, r, c).forEach(function (m) {
        out.push(m);
      });
    }
    return out;
  }

  /** 开局或冷却刚转好的第一个己方回合：技能不得直接杀将 */
  function skillMateBlocked(s, piece, res) {
    if (!res || !piece) return false;
    var mover = piece.color;
    if (res.status !== (mover === "r" ? "red" : "black")) return false;
    return s.turnCount[mover] <= (piece.readyTurn || 0);
  }

  /** 发动技能；opts.landing: 'stay' | 'move'（川：吃子后是否前进到目标格） */
  function applySkill(s, from, to, opts) {
    var p0 = at(s, from.r, from.c);
    if (!p0) return null;
    var mv = null;
    skillMoves(s, from.r, from.c).forEach(function (m) {
      if (m.r === to.r && m.c === to.c) mv = m;
    });
    if (!mv) return null;
    // 青是两段式技能：先校验第二段退格点，再在克隆局面里执行「先吃、后退一格」。
    var step = opts && opts.step ? opts.step : null;
    if (p0.char === "qing" && step) {
      var okStep = qingOptions(s, from, to).some(function (x) {
        return x.r === step.r && x.c === step.c;
      });
      if (!okStep) return null;
    }
    var ns = cloneState(s);
    var p = ns.board[idx(from.r, from.c)];
    var target = ns.board[idx(to.r, to.c)];
    ns.board[idx(to.r, to.c)] = null;
    pushCaptured(ns, target);
    // 落点规则按角色固定：染强制不落点；丝/枫/青必须落到目标格；其余看 opts.landing。
    var landing = !!(opts && opts.landing === "move");
    if (p.char === "ran") landing = false; // 染：强制不落点
    if (p.char === "si") landing = true; // 丝：按车的方式吃子，落到目标格
    if (p.char === "feng") landing = true; // 枫：越障移动，必须落到目标格
    if (p.char === "qing") landing = true; // 青：先吃到目标格
    if (landing) {
      ns.board[idx(to.r, to.c)] = p;
      ns.board[idx(from.r, from.c)] = null;
    }
    // 青：第二段再退一格（可二次吃子）
    var stepCap = null;
    if (p.char === "qing" && step) {
      stepCap = ns.board[idx(step.r, step.c)];
      pushCaptured(ns, stepCap);
      ns.board[idx(step.r, step.c)] = p;
      ns.board[idx(to.r, to.c)] = null;
    }
    if (isInCheck(ns, p.color)) return null; // 4.4：技能不得使己方被将军/帅将照面
    // 冷却：默认取角色基数；枫按本次越过的己方棋子数动态计算（1 子→2、2 子→3、3+→4 回合）。
    // 冷却从「本次行动之后的下一个己方回合」起算：readyTurn = turnCount + cd + 1。
    var cd = p.skillCd;
    if (p.char === "feng") cd = Math.min(4, (mv.crossed || 1) + 1); // 越 1→2 / 2→3 / 3+→4
    p.readyTurn = ns.turnCount[p.color] + cd + 1;
    if (p.char === "ran") p.blockedTurn = ns.turnCount[p.color] + 1; // 染：下一己方回合不能行动
    ns.history.push({
      from: from,
      to: to,
      piece: p.type,
      color: p.color,
      capture: target ? target.text : null,
      capture2: stepCap ? stepCap.text : null,
      step: step,
      skill: p.char,
      landing: landing,
      cd: cd,
      crossed: mv.crossed || 0,
    });
    // 统一结算；若这是技能「首个可用回合」且直接杀将，则本次技能视为不可发动（见 skillMateBlocked）。
    var out = finishTurn(ns, p.color, p, opts && opts.fast);
    if (skillMateBlocked(s, p0, out)) return null; // 首个可用回合不得用技能直接杀将
    out.captured = target;
    out.cd = cd;
    return out;
  }

  // UI 冷却数字：本方回合尚未行动时按完整剩余回合显示；进入对方回合后减 1，
  // 即「行动后才减少」，避免玩家看到数字先降却仍不能用。
  /** 角色技能剩余冷却（还需等待的完整己方回合数，0 表示可用） */
  function skillCooldownLeft(s, p) {
    if (!p || !p.char) return 0;
    var rem = p.readyTurn - s.turnCount[p.color];
    if (rem <= 0) return 0;
    // 本方回合尚未行动：本回合仍处于冷却，按 rem 计；对方回合按 rem-1 计
    return s.turn === p.color ? rem : rem - 1;
  }

  // ==========================================================================
  // 五、鸦 · 马踏山河（B 型叠子：鸦在上、下层棋子休眠）
  // ==========================================================================
  // 与零的 A 型叠子不同：鸦占据目标格，下层棋子（under）仍留在棋盘上但不能动，
  // 被吃时两子同死；下一己方回合鸦必须离开叠子格，一步都走不了则自动返回原格。
  // ---------------- 鸦·马踏山河（B 型叠子） ----------------

  /** 无视蹩马腿的马走法（用于鸦离开叠子格） */
  function horseMovesIgnoringLeg(s, r, c) {
    var p = at(s, r, c);
    if (!p) return [];
    var out = [];
    [
      [-2, -1], [-2, 1], [2, -1], [2, 1],
      [-1, -2], [1, -2], [-1, 2], [1, 2],
    ].forEach(function (m) {
      var rr = r + m[0], cc = c + m[1];
      if (!inBoard(rr, cc)) return;
      var t = at(s, rr, cc);
      if (t && t.color === p.color) return;
      if (t && t.type === "K") return;
      out.push({ r: rr, c: cc, capture: !!t });
    });
    return out;
  }

  // 叠子目标必须是日字落点上的己方棋子；蹩马腿判定与普通马一致（腿格有子即挡）。
  /** 鸦能到达的日字格（含己方棋子所在格，但校验蹩马腿） */
  function yaMoves(s, r, c) {
    var p = at(s, r, c);
    if (!p) return [];
    var out = [];
    [
      [-2, -1], [-2, 1], [2, -1], [2, 1],
      [-1, -2], [1, -2], [-1, 2], [1, 2],
    ].forEach(function (m) {
      var rr = r + m[0], cc = c + m[1];
      if (!inBoard(rr, cc)) return;
      var lr, lc;
      if (Math.abs(m[0]) === 2) {
        lr = r + m[0] / 2;
        lc = c;
      } else {
        lr = r;
        lc = c + m[1] / 2;
      }
      if (at(s, lr, lc)) return; // 蹩马腿
      out.push({ r: rr, c: cc });
    });
    return out;
  }

  // 可叠目标：己方棋子（非帅/将、非叠子格）；需技能就绪且鸦当前没有 under；
  // 模拟叠上后不能造成己方被将军，否则该目标不合法。
  /** 鸦可以把日字落点上的己方棋子叠住（含蹩马腿判定） */
  function stackTargets(s, r, c) {
    var p = at(s, r, c);
    if (!p || p.char !== "ya" || p.under || !isSkillReady(s, p)) return [];
    var res = [];
    yaMoves(s, r, c).forEach(function (m) {
      var t = at(s, m.r, m.c);
      if (!t || t.color !== p.color) return; // 落点必须是己方棋子
      if (t.type === "K" || t.under) return; // 不能是帅/将，也不能叠在叠子格上
      var ns = cloneState(s);
      var top = ns.board[idx(r, c)];
      var ally = ns.board[idx(m.r, m.c)];
      ns.board[idx(r, c)] = null;
      ns.board[idx(m.r, m.c)] = top;
      top.under = ally;
      if (isInCheck(ns, p.color)) return;
      res.push({ r: m.r, c: m.c, type: "skill", capture: false, char: "ya", landing: "move", stack: true });
    });
    return res;
  }

  // 叠子状态下鸦的走法：无视蹩马腿；若原格已被敌子占据，可把「回原格」当成一步吃子；
  // 模拟时下层留在原格、鸦单独落下，再过滤吃将与送将的走法。
  /** 叠子状态下鸦的合法走法（强制移动、无视蹩马腿） */
  function stackMoveTargets(s, r, c) {
    var p = at(s, r, c);
    if (!p || p.char !== "ya" || !p.under) return [];
    var base = horseMovesIgnoringLeg(s, r, c);
    // 原格被敌方棋子占据：可以直接走回并吃子
    if (p.stackOrigin) {
      var occ = at(s, p.stackOrigin.r, p.stackOrigin.c);
      if (occ && occ.color !== p.color && occ.type !== "K") base.push({ r: p.stackOrigin.r, c: p.stackOrigin.c, capture: true });
    }
    return base.filter(function (m) {
      var ns = cloneState(s);
      var top = ns.board[idx(r, c)];
      var under = top.under;
      top.under = null;
      top.mustMove = false;
      ns.board[idx(r, c)] = under;
      var tgt = ns.board[idx(m.r, m.c)];
      if (tgt && tgt.type === "K") return false;
      ns.board[idx(m.r, m.c)] = top;
      return !isInCheck(ns, top.color);
    });
  }

  // 找出该方处于「必须行动」状态的鸦（有 under 且 mustMove）。
  /** 判断某方是否有必须行动的鸦 */
  function forcedYa(s, color) {
    for (var r = 0; r < ROWS; r++)
      for (var c = 0; c < COLS; c++) {
        var p = s.board[idx(r, c)];
        if (p && p.color === color && p.char === "ya" && p.under) return { r: r, c: c, p: p };
      }
    return null;
  }

  // 强制返回（叠子解除）的三种情况：
  //   1) 原格被己方棋子占 → 本回合不返回，解除限制并标记 pendingReturn，之后每个己方回合末重试；
  //   2) 返回后会造成己方被将军/帅将照面 → 本次不返回（保留叠子，下回合再试）；
  //   3) 正常返回 / 原格有敌子 → 吃掉敌子再返回，并写一条 autoReturn 历史。
  /** 叠子解除：鸦回到跳跃前的格子（下层留在原格） */
  function resolveYaReturn(ns, f) {
    var top = f.p;
    var under = top.under;
    var org = top.stackOrigin;
    if (!org) return false;
    var occ = at(ns, org.r, org.c);
    if (occ && occ.color === top.color) {
      top.mustMove = false; // 原格被己方占：本次不返回，限制解除
      top.pendingReturn = true; // 之后每个己方回合结束时自动重试
      return false;
    }
    // 4.4：返回后不能造成己方被将军或帅将照面
    var test = cloneState(ns);
    var tTop = test.board[idx(f.r, f.c)];
    tTop.under = null;
    test.board[idx(f.r, f.c)] = under;
    test.board[idx(org.r, org.c)] = tTop;
    if (isInCheck(test, top.color)) return false;
    top.under = null;
    top.mustMove = false;
    top.pendingReturn = false;
    top.liftedTurn = -1;
    ns.board[idx(f.r, f.c)] = under; // 下层留在原格
    pushCaptured(ns, occ); // 原格有敌子：吃掉再回
    ns.board[idx(org.r, org.c)] = top;
    ns.history.push({
      from: { r: f.r, c: f.c },
      to: { r: org.r, c: org.c },
      piece: "N",
      color: top.color,
      capture: occ ? occ.text : null,
      skill: "ya",
      landing: true,
      autoReturn: true,
    });
    return true;
  }

  // 回合开始的顺序很重要：
  //   1) 行动方正被将军 → 强制鸦限制让位给「应将」（仅本回合解除，叠子不拆）；
  //   2) 否则强制鸦若一步都走不了（被堵死等）→ 自动返回原格。
  // 注意：beginTurn 会修改传入的 state，只应在 finishTurn 内部对克隆局面调用。
  /** 回合开始处理：强制行动 / 应将优先 / 无路可走自动返回 */
  function beginTurn(ns) {
    var f = forcedYa(ns, ns.turn);
    if (!f) return;
    if (isInCheck(ns, ns.turn)) {
      // 应将义务优先：强制限制仅在本回合解除，叠子保持不变
      f.p.liftedTurn = ns.turnCount[ns.turn];
      return;
    }
    if (stackMoveTargets(ns, f.r, f.c).length === 0) resolveYaReturn(ns, f);
  }

  // 对 UI / 合法性判断的「有效强制鸦」：mustMove 且本回合限制未被应将解除。
  /** 当前是否有生效的强制行动鸦（本回合未被应将解除） */
  function forcedYaActive(s, color) {
    var f = forcedYa(s, color);
    if (!f || !f.p.mustMove) return null;
    if (f.p.liftedTurn === s.turnCount[color]) return null;
    return f;
  }

  // ==========================================================================
  // 六、回合结算（所有行动的公共出口）
  // ==========================================================================
  // 顺序：
  //   1) endOfOwnTurn：承载中的零若本回合没行动则尝试落地；鸦 pendingReturn 重试返回；
  //   2) 换边，并把新行动方的 turnCount +1；
  //   3) skipReplies=true（AI 搜索用的快速结算）到此为止，只切换到对方；
  //   4) beginTurn：应将优先 / 强制鸦 / 无路自动返回；
  //   5) 统计对方应手 replies：为 0 → 将死（被将军）或困毙（未被将军），判 mover 胜；
  //   6) 自然限着：连续 120 个半回合无吃子 → 和棋（60 回合）；
  //   7) 三次重复：同一局面指纹第 3 次出现 → mover 连续将军 ≥3 次判长将负，否则和棋。
  // 返回：{state, check, status, drawReason, replies, forced}
  //   status: 'playing' | 'red' | 'black' | 'draw'（red/black 表示该方获胜）
  function finishTurn(ns, mover, actPiece, skipReplies) {
    endOfOwnTurn(ns, mover, actPiece); // 零：回合结束时尝试落地
    ns.turn = mover === "r" ? "b" : "r";
    ns.turnCount[ns.turn]++;
    ns.moveNo++;
    if (skipReplies) {
      // AI 搜索用快速结算：只切换回合，不统计应手/胜负
      return { state: ns, check: false, status: "playing", drawReason: null, replies: null, forced: null };
    }
    beginTurn(ns);
    var inCheck = isInCheck(ns, ns.turn);
    var forced = forcedYa(ns, ns.turn);
    var replies = forced && forced.p.mustMove ? stackMoveTargets(ns, forced.r, forced.c) : allLegalMoves(ns, ns.turn);
    var status = replies.length === 0 ? (mover === "r" ? "red" : "black") : "playing";
    var drawReason = null;

    // 自然限着 / 连续将军 / 三次重复
    var last = ns.history[ns.history.length - 1];
    // 半回合计数：本步有吃子则清零，否则 +1；达到 120（60 回合）判和。
    ns.idlePlies = last && last.capture ? 0 : (ns.idlePlies || 0) + 1;
    // 连续将军：本步将军 → 行动方计数 +1、对方清零；未将军 → 双方清零。
    ns.checkStreak = ns.checkStreak || { r: 0, b: 0 };
    if (inCheck) {
      ns.checkStreak[mover] = (ns.checkStreak[mover] || 0) + 1;
      ns.checkStreak[mover === "r" ? "b" : "r"] = 0;
    } else {
      ns.checkStreak.r = 0;
      ns.checkStreak.b = 0;
    }
    ns.posHistory = ns.posHistory || [];
    // 记录当前局面指纹，并统计此前出现过几次（加上本次共 3 次即三次重复）。
    var key = positionKey(ns);
    var seen = 0;
    for (var i = 0; i < ns.posHistory.length; i++) if (ns.posHistory[i] === key) seen++;
    ns.posHistory.push(key);
    if (status === "playing") {
      if (seen + 1 >= 3) {
        if ((ns.checkStreak[mover] || 0) >= 3) {
          status = mover === "r" ? "black" : "red"; // 长将判负
          drawReason = "长将判负";
        } else {
          status = "draw";
          drawReason = "三次重复局面";
        }
      } else if ((ns.idlePlies || 0) >= 120) {
        status = "draw";
        drawReason = "自然限着 60 回合";
      }
    }
    return { state: ns, check: inCheck, status: status, drawReason: drawReason, replies: replies.length, forced: forced && forced.p.mustMove ? forced : null };
  }

  // ==========================================================================
  // 七、零 · 可视零界（A 型叠子：载子休眠、不占格）
  // ==========================================================================
  // 与鸦不同：零不移动，把「正前方一格」的己方棋子收进 carry（该格随即变空），
  // 之后零可以正常走子（但不能吃子），落点正前方必须为空，移动后立即落地；
  // 若本回合没动，回合结束时也尝试落地；落地后技能才进入冷却。
  // ---------------- 零·可视零界（A 型叠子：载子休眠） ----------------

  /** 某棋子正前方一格 */
  function frontOf(p, r, c) {
    var d = p.color === "r" ? -1 : 1;
    return { r: r + d, c: c };
  }

  // 载子目标 = 正前方一格的己方棋子（不能是帅/将，也不能套另一个零），
  // 且收走该子后不能造成零方被将军（例如不能把挡将的子抽走）。
  /** 零可叠放的载子目标：正前方一格为己方棋子（非帅将、非另一个零） */
  function zeroTargets(s, r, c) {
    var p = at(s, r, c);
    if (!p || p.char !== "ling" || p.carry || !isSkillReady(s, p)) return [];
    var f = frontOf(p, r, c);
    if (!inBoard(f.r, f.c)) return [];
    var t = at(s, f.r, f.c);
    if (!t || t.color !== p.color) return [];
    if (t.type === "K" || t.char === "ling") return [];
    var ns = cloneState(s);
    ns.board[idx(f.r, f.c)] = null;
    if (isInCheck(ns, p.color)) return [];
    return [{ r: f.r, c: f.c, type: "skill", capture: false, char: "ling", landing: "move", carry: true }];
  }

  // 承载状态下的走法限制：落点必须为空（不能吃子），且落点正前方一格也空
  // ——因为落地发生在移动之后，正前方被占就无处放载子。
  /** 零（载子状态）移动的落点限制：落点正前方一格必须为空且在场内 */
  function zeroMoveOk(s, p, to) {
    if (at(s, to.r, to.c)) return false; // 载子状态不能吃子
    var f = frontOf(p, to.r, to.c);
    if (!inBoard(f.r, f.c)) return false;
    return !at(s, f.r, f.c);
  }

  // ==========================================================================
  // 八、角色复活
  // ==========================================================================
  // 复活 = 用死亡区里的角色替换「己方半场的一枚基础棋子」。
  // 候选条件：该角色已阵亡、未复活过、当前不在场（含叠子下层/载子）、等待期已到。
  // 每个角色全局只允许复活 1 次：棋子上的 reviveUsed 与局面级 reviveUsed 双记录，
  // 后者保证悔棋回滚后也不会重复复活。
  /** 可复活的角色列表（死亡区、未复活过、等待期满、该角色不在场上） */
  function reviveCandidates(s, color) {
    var usedMap = s.reviveUsed || {};
    var alive = {};
    for (var r = 0; r < ROWS; r++)
      for (var c = 0; c < COLS; c++) {
        var p = s.board[idx(r, c)];
        if (!p) continue;
        if (p.char) alive[p.color + "|" + p.char] = true;
        if (p.under && p.under.char) alive[p.under.color + "|" + p.under.char] = true;
        if (p.carry && p.carry.char) alive[p.carry.color + "|" + p.carry.char] = true;
      }
    var out = [];
    s.captured.forEach(function (p) {
      if (!p || !p.char || p.color !== color) return;
      if (p.reviveUsed || usedMap[color + "|" + p.char]) return;
      if (alive[color + "|" + p.char]) return;
      if (s.turnCount[color] < (p.reviveAt || 0)) return;
      out.push(p);
    });
    return out;
  }

  // 可替换目标：己方半场的普通基础棋子（非帅将、非角色、非叠子/载子格）。
  /** 可被复活替换的基础棋子格（己方半场、非帅将、非角色、非叠子/载子格） */
  function reviveTargets(s, color) {
    var out = [];
    for (var r = 0; r < ROWS; r++)
      for (var c = 0; c < COLS; c++) {
        var p = s.board[idx(r, c)];
        if (!p || p.color !== color) continue;
        if (p.type === "K" || p.char) continue;
        if (p.under || p.carry) continue;
        if (!ownHalf(r, color)) continue;
        out.push({ r: r, c: c });
      }
    return out;
  }

  // 复活结算细节：
  //   - 被将军或处于强制鸦回合不能复活（复活也算一步行动）；
  //   - 被替换的基础棋子进死亡区；
  //   - 新角色技能冷却从下一个己方回合起算（readyTurn = turnCount + cd + 1；枫复活后统一按 4 回合）；
  //   - history 记 skill='revive'，UI 据此显示「复活」记录。
  /** 发动复活：用死亡区的角色替换己方半场的一枚基础棋子 */
  function applyRevive(s, charKey, to, fast) {
    var color = s.turn;
    if (isInCheck(s, color)) return null; // 被将军时不能复活
    if (forcedYaActive(s, color)) return null; // 强制行动鸦的回合不能复活（复活也是行动）
    var cand = null;
    reviveCandidates(s, color).forEach(function (p) {
      if (p.char === charKey) cand = p;
    });
    if (!cand) return null;
    var ok = reviveTargets(s, color).some(function (t) {
      return t.r === to.r && t.c === to.c;
    });
    if (!ok) return null;
    var ns = cloneState(s);
    var meta = CHAR_MAP[charKey];
    var p = makePiece(meta.type, color, charKey);
    var rcd = meta.cd || 0;
    if (charKey === "feng") rcd = 4; // 枫：复活后统一按 4 个己方回合
    p.readyTurn = ns.turnCount[color] + rcd + 1; // 复活后技能按原 CD，自下一个己方回合起算
    var old = ns.board[idx(to.r, to.c)];
    ns.board[idx(to.r, to.c)] = p;
    pushCaptured(ns, old); // 被替换的基础棋子进死亡区
    ns.captured.forEach(function (q) {
      if (q.char === charKey && q.color === color) q.reviveUsed = true;
    });
    ns.reviveUsed = ns.reviveUsed || {};
    ns.reviveUsed[color + "|" + charKey] = true; // 局面级记录：悔棋回滚也不会误记
    ns.history.push({ from: { r: to.r, c: to.c }, to: { r: to.r, c: to.c }, piece: meta.type, color: color, capture: old.text, skill: "revive", landing: true, char: charKey, revive: true });
    var out = finishTurn(ns, color, p, fast);
    out.captured = old;
    return out;
  }

  // 保护判定：在目标格临时放一枚敌方兵，再看己方攻击范围是否覆盖该格。
  // 用于「悬子」估值与危险提示：被己方保护的棋子不算白送（被吃后可反吃）。
  /** 某格是否被己方棋子保护（敌方吃上去后能否反吃） */
  function isDefended(s, color, r, c) {
    var test = cloneState(s);
    var enemy = color === "r" ? "b" : "r";
    test.board[idx(r, c)] = makePiece("P", enemy);
    var att = attackedSquares(test, color);
    return !!att[r + "," + c];
  }

  // 双方最近一步（UI 上一步高亮用）：
  //   实际停留格 stay 取「行动后的最终位置」：多段技能取 step、原地技能/复活取起点、零落地取零的位置；
  //   moved=false 表示该方上一步棋子没有离开原格（只画白圈、不画起点白点）。
  /** 双方各自最近一步（用于界面高亮） */
  function lastMoves(s) {
    var out = { r: null, b: null };
    for (var i = s.history.length - 1; i >= 0; i--) {
      var m = s.history[i];
      if (!m || !m.color || out[m.color]) continue;
      // 实际停留格：多段技能取最终落点；原地技能/复活取起点
      var stay = m.to;
      if (m.step) stay = m.step;
      if (m.landing === false || m.skill === "revive") stay = m.from;
      if (m.skill === "ling" && m.drop) stay = m.from; // 零原地落地：零没动
      var moved = !(m.from && stay && m.from.r === stay.r && m.from.c === stay.c);
      out[m.color] = { from: m.from, stay: stay, moved: moved };
    }
    return out;
  }

  // 某方所有「可击杀格」的哈希表 {r,c:true}，包含就绪技能的覆盖格。
  // 依次用于：UI 危险预警、AI 评估（悬子 / 中心控制 / 活动空间）。
  /** 某方当前所有可击杀格（含就绪技能覆盖格） */
  function attackedSquares(s, color) {
    var map = {};
    for (var r = 0; r < ROWS; r++)
      for (var c = 0; c < COLS; c++) {
        var p = s.board[idx(r, c)];
        if (!p || p.color !== color) continue;
        pseudoAttacks(s, r, c).forEach(function (m) {
          map[m.r + "," + m.c] = true;
        });
      }
    return map;
  }

  // 落地（零）：正前方一格为空则把载子放下去、清空 carry；
  // 技能冷却从「落地这一步」起算；history 记 drop（UI 显示「落地 X」）。返回是否成功。
  /** 落地：把载子放到零正前方一格 */
  function attemptLanding(ns, r, c) {
    var p = at(ns, r, c);
    if (!p || p.char !== "ling" || !p.carry) return false;
    var f = frontOf(p, r, c);
    if (!inBoard(f.r, f.c)) return false;
    if (at(ns, f.r, f.c)) return false;
    var carried = p.carry;
    ns.board[idx(f.r, f.c)] = carried;
    p.carry = null;
    p.readyTurn = ns.turnCount[p.color] + p.skillCd + 1; // 技能结束起算冷却
    ns.history.push({
      from: { r: r, c: c },
      to: { r: f.r, c: f.c },
      piece: "P",
      color: p.color,
      capture: null,
      skill: "ling",
      landing: true,
      drop: carried.text,
    });
    return true;
  }

  // 发动可视零界：把正前方一格的己方棋子收进 carry（该格清空），写一条 carry 历史；
  // 结算后同样要检查「首个可用回合不得直接杀将」的限制。
  /** 发动可视零界：把正前方一格的己方棋子叠到零身上 */
  function applyZeroStack(s, from, fast) {
    var valid = zeroTargets(s, from.r, from.c).length > 0;
    if (!valid) return null;
    var ns = cloneState(s);
    var ling = ns.board[idx(from.r, from.c)];
    var f = frontOf(ling, from.r, from.c);
    var ally = ns.board[idx(f.r, f.c)];
    ns.board[idx(f.r, f.c)] = null;
    ling.carry = ally;
    ns.history.push({
      from: { r: f.r, c: f.c },
      to: from,
      piece: "P",
      color: ling.color,
      capture: null,
      skill: "ling",
      landing: false,
      carry: ally.text,
    });
    var res = finishTurn(ns, ling.color, ling, fast);
    if (skillMateBlocked(s, at(s, from.r, from.c), res)) return null;
    res.captured = null;
    return res;
  }

  // 己方回合结束时的被动结算，在 finishTurn 换边之前调用：
  //   零：本回合没有行动的承载零尝试落地；
  //   鸦：pendingReturn（原格被己方占）在之后每个己方回合末重试返回。
  /** 回合结束：承载中的零若本回合没有行动，尝试落地一次 */
  function endOfOwnTurn(ns, mover, actPiece) {
    for (var r = 0; r < ROWS; r++)
      for (var c = 0; c < COLS; c++) {
        var p = ns.board[idx(r, c)];
        if (!p || p.color !== mover) continue;
        // 零：回合未行动则尝试落地
        if (p.char === "ling" && p.carry && !(actPiece && actPiece.id === p.id)) attemptLanding(ns, r, c);
        // 鸦：原格被己方占时，每个己方回合结束重试返回
        if (p.char === "ya" && p.under && p.pendingReturn) resolveYaReturn(ns, { r: r, c: c, p: p });
      }
  }

  // 发动马踏山河：鸦跳到落点友军头上，设置 under / stackOrigin / mustMove，
  // 冷却按自身 skillCd 起算（2 回合）；此后该方每个回合都被强制只能动这只鸦。
  /** 发动马踏山河：鸦叠到落点的己方棋子身上 */
  function applyStack(s, from, to, fast) {
    var valid = stackTargets(s, from.r, from.c).some(function (m) {
      return m.r === to.r && m.c === to.c;
    });
    if (!valid) return null;
    var ns = cloneState(s);
    var top = ns.board[idx(from.r, from.c)];
    var ally = ns.board[idx(to.r, to.c)];
    ns.board[idx(from.r, from.c)] = null;
    ns.board[idx(to.r, to.c)] = top;
    top.under = ally;
    top.stackOrigin = { r: from.r, c: from.c };
    top.mustMove = true;
    top.readyTurn = ns.turnCount[top.color] + top.skillCd + 1;
    ns.history.push({
      from: from,
      to: to,
      piece: "N",
      color: top.color,
      capture: null,
      skill: "ya",
      landing: true,
      stack: ally.text,
    });
    var res = finishTurn(ns, top.color, top, fast);
    if (skillMateBlocked(s, at(s, from.r, from.c), res)) return null;
    res.captured = null;
    return res;
  }

  // 叠子状态下鸦行动：下层留在原格、鸦单独落到 to，可吃子；
  // 合法性已由 stackMoveTargets 过滤（含不能吃将、不能送将）。
  /** 叠子状态下鸦行动：离开叠子格，下层棋子留在原格 */
  function applyStackMove(s, from, to, fast) {
    var valid = stackMoveTargets(s, from.r, from.c).some(function (m) {
      return m.r === to.r && m.c === to.c;
    });
    if (!valid) return null;
    var ns = cloneState(s);
    var top = ns.board[idx(from.r, from.c)];
    var under = top.under;
    top.under = null;
    top.mustMove = false;
    ns.board[idx(from.r, from.c)] = under;
    var tgt = ns.board[idx(to.r, to.c)];
    ns.board[idx(to.r, to.c)] = top;
    pushCaptured(ns, tgt);
    ns.history.push({
      from: from,
      to: to,
      piece: "N",
      color: top.color,
      capture: tgt ? tgt.text : null,
      skill: "ya",
      landing: true,
      unstack: under.text,
    });
    var res = finishTurn(ns, top.color, top, fast);
    res.captured = tgt || null;
    return res;
  }

  // ==========================================================================
  // 九、合法性过滤与胜负判定
  // ==========================================================================
  // 被将军 = 帅将照面，或己方帅/将被对方任意伪攻击格覆盖；
  // 找不到帅/将也视为被将（异常局面保护）。
  function isInCheck(s, color) {
    if (kingsFacing(s)) return true;
    var k = findKing(s, color);
    if (!k) return true;
    var enemy = color === "r" ? "b" : "r";
    for (var r = 0; r < ROWS; r++)
      for (var c = 0; c < COLS; c++) {
        var p = s.board[idx(r, c)];
        if (!p || p.color !== enemy) continue;
        var moves = pseudoAttacks(s, r, c);
        for (var i = 0; i < moves.length; i++)
          if (moves[i].r === k.r && moves[i].c === k.c) return true;
      }
    return false;
  }

  // 真正的合法走法 = 伪走法过滤「走完后己方被将军」。
  // 额外处理：染被封锁的回合没有走法；承载中的零受 zeroMoveOk 限制（落点及其正前方必须为空）。
  /** 真正合法的走法（不能送将 / 不能造成帅将照面）。 */
  function legalMovesFrom(s, r, c) {
    var p = at(s, r, c);
    if (!p || p.color !== s.turn) return [];
    if (p.blockedTurn === s.turnCount[s.turn]) return []; // 染：本回合不能行动
    return pseudoMoves(s, r, c).filter(function (m) {
      if (p.char === "ling" && p.carry && !zeroMoveOk(s, p, { r: m.r, c: m.c })) return false;
      var ns = cloneState(s);
      ns.board[idx(m.r, m.c)] = ns.board[idx(r, c)];
      ns.board[idx(r, c)] = null;
      return !isInCheck(ns, p.color);
    });
  }

  // 技能是否真的可执行：真正调用一次 apply* 看返回是否非空。
  // 用途：将死/困毙与「无子可动」判定必须把技能算进去，否则会把有技能可走的局面误判为困毙；
  // 同时避免 allLegalMoves 把 UI 上被「技能杀将限制」挡住的虚招算成有棋可走。
  /** 技能行动是否真的可以执行且合法（用于将死/困毙判定，避免虚招） */
  function skillActionPlayable(s, r, c, m) {
    if (!m || (m.skill === false)) return false;
    var p = at(s, r, c);
    if (!p || !p.char) return false;
    var from = { r: r, c: c };
    var to = { r: m.r, c: m.c };
    try {
      var res = null;
      if (p.char === "chuan") res = applySkill(s, from, to, { landing: "move" });
      else if (p.char === "ran") res = applySkill(s, from, to, { landing: "stay" });
      else if (p.char === "si" || p.char === "feng") res = applySkill(s, from, to, { landing: "move" });
      else if (p.char === "qing") {
        var opts = qingOptions(s, from, to);
        for (var i = 0; i < opts.length && !res; i++) {
          res = applySkill(s, from, to, { landing: "move", step: { r: opts[i].r, c: opts[i].c } });
        }
      } else if (p.char === "ya") res = applyStack(s, from, to);
      else if (p.char === "ling") res = applyZeroStack(s, from);
      return !!res;
    } catch (e) {
      return false;
    }
  }

  // 某方全部可行动作（普通走法 + 可执行技能 + 骥两段 + 零叠载），用于：
  //   将死/困毙判定、AI 候选生成、复活时机判断。
  // 骥/零是两段式，这里只塞一个占位项（to=第一个候选），只为回答「有没有棋可走」。
  function allLegalMoves(s, color) {
    var out = [];
    for (var r = 0; r < ROWS; r++)
      for (var c = 0; c < COLS; c++) {
        var p = s.board[idx(r, c)];
        if (p && p.color === color) {
          var blocked = p.blockedTurn === s.turnCount[color];
          var ms = blocked ? [] : pseudoMoves(s, r, c).filter(function (m) {
            if (p.char === "ling" && p.carry && !zeroMoveOk(s, p, { r: m.r, c: m.c })) return false;
            var ns = cloneState(s);
            ns.board[idx(m.r, m.c)] = ns.board[idx(r, c)];
            ns.board[idx(r, c)] = null;
            return !isInCheck(ns, color);
          });
          ms.forEach(function (m) {
            out.push({ from: { r: r, c: c }, to: { r: m.r, c: m.c }, capture: m.capture });
          });
          if (!blocked) skillMoves(s, r, c).forEach(function (m) {
            if (skillActionPlayable(s, r, c, m)) {
              out.push({ from: { r: r, c: c }, to: { r: m.r, c: m.c }, capture: true, skill: true });
            }
          });
          // 骥的列阵：两段式技能，只要有可选的斜邻友军就算有合法行动
          if (p.char === "ji" && isSkillReady(s, p) && jiCandidates(s, r, c).length > 0) {
            var cands = jiCandidates(s, r, c);
            out.push({ from: { r: r, c: c }, to: cands[0], skill: "ji", ally: true });
          }
          // 零的可视零界：正前方有可叠加的己方棋子
          if (p.char === "ling" && zeroTargets(s, r, c).length > 0) {
            out.push({ from: { r: r, c: c }, to: zeroTargets(s, r, c)[0], skill: "ling" });
          }
        }
      }
    return out;
  }

  // 普通走子（含吃子；吃叠子格两子同死）。
  // 零携带载子移动后，当回合立即尝试落地；之后统一 finishTurn 结算。
  /** 走子；返回 {state, captured, check, status} */
  function applyMove(s, from, to, opts) {
    var ns = cloneState(s);
    var p = ns.board[idx(from.r, from.c)];
    if (!p) return null;
    var cap = ns.board[idx(to.r, to.c)];
    ns.board[idx(to.r, to.c)] = p;
    ns.board[idx(from.r, from.c)] = null;
    if (cap) {
      pushCaptured(ns, cap); // 吃叠子格：两子同死
    }
    ns.history.push({ from: from, to: to, piece: p.type, color: p.color, capture: cap ? cap.text : null });
    var mover = p.color;
    if (p.char === "ling" && p.carry) attemptLanding(ns, to.r, to.c); // 零移动后当回合结算落地
    var out = finishTurn(ns, mover, p, opts && opts.fast);
    out.captured = cap;
    return out;
  }

  // 权威胜负判定（供 UI 兜底 / 调试摆好局面时使用）：
  // 无合法行动即终局——被将军为将死，否则为困毙。
  function statusOf(s) {
    var moves = allLegalMoves(s, s.turn);
    if (moves.length === 0) {
      return { over: true, winner: s.turn === "r" ? "black" : "red", reason: isInCheck(s, s.turn) ? "将死" : "困毙" };
    }
    return { over: false, inCheck: isInCheck(s, s.turn) };
  }

  // UI 接口：某格的合法落点列表（选中棋子时出蓝点提示用）。
  /** 用于 UI：给出某方全部可走点 {from,to,capture} */
  function hints(s, r, c) {
    return legalMovesFrom(s, r, c);
  }
  // ==========================================================================
  // 十、导出接口（ui.js 与 tests/test_rules.js 都只通过这里访问规则）
  // ==========================================================================
  // 分组：常量/工厂 → 走法与合法性 → 技能目标与结算 → 叠子与复活 → 判定与辅助。

  return {
    COLS: COLS,
    ROWS: ROWS,
    CHARACTERS: CHARACTERS,
    CHAR_MAP: CHAR_MAP,
    NAME: NAME,
    idx: idx,
    inBoard: inBoard,
    createInitialState: createInitialState,
    makePiece: makePiece,
    cloneState: cloneState,
    legalMovesFrom: legalMovesFrom,
    allLegalMoves: allLegalMoves,
    applyMove: applyMove,
    isInCheck: isInCheck,
    kingsFacing: kingsFacing,
    findKing: findKing,
    statusOf: statusOf,
    pseudoMoves: pseudoMoves,
    pseudoAttacks: pseudoAttacks,
    isSkillReady: isSkillReady,
    skillMoves: skillMoves,
    applySkill: applySkill,
    qingOptions: qingOptions,
    jiOptions: jiOptions,
    jiCandidates: jiCandidates,
    applyJiSkill: applyJiSkill,
    stackTargets: stackTargets,
    stackMoveTargets: stackMoveTargets,
    applyStack: applyStack,
    applyStackMove: applyStackMove,
    forcedYa: forcedYa,
    resolveYaReturn: resolveYaReturn,
    horseMovesIgnoringLeg: horseMovesIgnoringLeg,
    zeroTargets: zeroTargets,
    reviveCandidates: reviveCandidates,
    reviveTargets: reviveTargets,
    applyRevive: applyRevive,
    forcedYaActive: forcedYaActive,
    attackedSquares: attackedSquares,
    isDefended: isDefended,
    lastMoves: lastMoves,
    applyZeroStack: applyZeroStack,
    zeroMoveOk: zeroMoveOk,
    attemptLanding: attemptLanding,
    frontOf: frontOf,
    skillCooldownLeft: skillCooldownLeft,
  };
});
