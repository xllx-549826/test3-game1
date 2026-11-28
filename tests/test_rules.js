// 规则引擎单元测试（在仓库根目录执行：node tests/test_rules.js）
const path = require("path");
const XQ = require(path.join(__dirname, "..", "原型", "rules.js"));

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra ? "  -> " + JSON.stringify(extra) : "")); }
}
function eq(a, b, name) { ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b }); }
const idx = XQ.idx;

function mk(pieces, turn) {
  const s = {
    board: new Array(90).fill(null),
    turn: turn || "r",
    moveNo: 1,
    history: [],
    captured: [],
    turnCount: { r: 1, b: turn === "b" ? 1 : 0 },
  };
  pieces.forEach(([r, c, type, color, char]) => { s.board[idx(r, c)] = XQ.makePiece(type, color, char || null); });
  return s;
}
function put(s, r, c, type, color, char) { s.board[idx(r, c)] = XQ.makePiece(type, color, char || null); return s; }
function movesOf(s, r, c) { return XQ.legalMovesFrom(s, r, c).map((m) => m.r + "," + m.c).sort(); }
// 常用底座：红帅 (9,4)，黑将 (0,3)（不同纵线，避免照面干扰）
const BASE = [[9, 4, "K", "r"], [0, 3, "K", "b"]];

// ---------- 1. 初始局面 ----------
let s = XQ.createInitialState();
ok(s.board.filter(Boolean).length === 32, "初始 32 枚棋子");
ok(s.turn === "r", "红先");
eq(movesOf(s, 6, 0), ["5,0"], "红兵过河前只能向前一格");
eq(movesOf(s, 9, 1), ["7,0", "7,2"].sort(), "红马两路可走");
eq(movesOf(s, 9, 2), ["7,0", "7,4"].sort(), "红相走田字两路");
eq(movesOf(s, 9, 4), ["8,4"], "红帅九宫内一格");

// ---------- 2. 炮 ----------
s = mk(BASE.concat([[5, 4, "C", "r"], [4, 4, "P", "r"], [3, 4, "R", "b"]]));
let mm = XQ.pseudoMoves(s, 5, 4);
ok(mm.some((m) => m.r === 3 && m.c === 4 && m.capture), "炮隔 1 子可吃");
put(s, 6, 4, "R", "b");
ok(!XQ.pseudoMoves(s, 5, 4).some((m) => m.r === 6 && m.c === 4), "炮无炮架不能吃");

// ---------- 3. 马腿 ----------
s = mk(BASE.concat([[5, 4, "N", "r"], [4, 4, "P", "r"]]));
mm = XQ.pseudoMoves(s, 5, 4).map((m) => m.r + "," + m.c);
ok(!mm.includes("3,3") && !mm.includes("3,5"), "马腿被堵：正上方向两路不可走");
ok(mm.includes("4,2") && mm.includes("4,6"), "未被堵的方向仍可走");

// ---------- 4. 象 ----------
s = mk(BASE.concat([[9, 2, "B", "r"], [8, 1, "P", "r"]]));
mm = XQ.pseudoMoves(s, 9, 2).map((m) => m.r + "," + m.c);
ok(!mm.includes("7,0"), "塞象眼不可走");
ok(mm.includes("7,4"), "另一方向可走");
s = mk(BASE.concat([[5, 2, "B", "r"]]));
mm = XQ.pseudoMoves(s, 5, 2).map((m) => m.r + "," + m.c);
ok(!mm.includes("3,0") && !mm.includes("3,4"), "相不能过河");

// ---------- 5. 帅将照面 ----------
s = mk([[9, 4, "K", "r"], [0, 4, "K", "b"]]);
ok(XQ.kingsFacing(s), "帅将照面判定");
ok(XQ.isInCheck(s, "r") && XQ.isInCheck(s, "b"), "照面时双方均被将军");
put(s, 5, 4, "P", "r");
ok(!XQ.kingsFacing(s), "中间有子不算照面");

// ---------- 6. 送将过滤 ----------
s = mk(BASE.concat([[4, 4, "R", "b"], [8, 4, "R", "r"]]));
let legal = XQ.legalMovesFrom(s, 8, 4).map((m) => m.r + "," + m.c);
ok(!legal.includes("8,3") && !legal.includes("8,5"), "移开挡子暴露帅=非法");
ok(legal.includes("7,4"), "继续挡着=合法");

// ---------- 7. 过河兵 ----------
s = mk(BASE.concat([[4, 4, "P", "r"]]));
eq(movesOf(s, 4, 4), ["3,4", "4,3", "4,5"].sort(), "过河兵三向可走");

// ---------- 8. 角色替换（镜像） ----------
s = XQ.createInitialState(["chuan", "feng"]);
ok(s.board[idx(6, 0)].char === "chuan" && s.board[idx(6, 0)].text === "川", "红兵→川");
ok(s.board[idx(9, 0)].char === "feng" && s.board[idx(9, 0)].text === "枫", "红车→枫");
ok(s.board[idx(3, 0)].char === "chuan", "黑卒镜像→川");
ok(s.board[idx(0, 0)].char === "feng", "黑车镜像→枫");
eq(movesOf(s, 6, 0), ["5,0"], "角色沿用兵种走法");

// ---------- 9. 吃子与回合 ----------
s = mk(BASE.concat([[5, 4, "R", "r"], [3, 4, "P", "b"]]));
let res = XQ.applyMove(s, { r: 5, c: 4 }, { r: 3, c: 4 });
ok(res && res.captured && res.captured.text === "卒", "吃子记录");
ok(res.state.captured.length === 1, "死亡区 +1");
ok(res.state.turn === "b", "回合切换");
ok(res.status === "playing", "对局继续");

// ---------- 10. 将死 ----------
// 黑将 (0,4)：两翼被己方象堵死，红车 (1,4) 贴身将军且被 (1,0) 的红车保护
s = mk([
  [0, 4, "K", "b"], [0, 3, "B", "b"], [0, 5, "B", "b"],
  [1, 4, "R", "r"], [1, 0, "R", "r"], [9, 4, "K", "r"],
], "b");
ok(!XQ.kingsFacing(s), "（前置）帅将不照面");
let st = XQ.statusOf(s);
ok(st.over && st.winner === "red", "将死判定", st);

// ---------- 11. 困毙（无子可动但未被将军） ----------
// 黑将 (0,4) 三个逃路全部被红车控制，但 (0,4) 本身未被攻击 → 困毙
s = mk([
  [0, 4, "K", "b"],
  [2, 3, "R", "r"], [2, 5, "R", "r"], [1, 0, "R", "r"],
  [9, 3, "K", "r"],
], "b");
ok(!XQ.isInCheck(s, "b"), "（前置）黑将未被将军");
st = XQ.statusOf(s);
ok(st.over && st.winner === "red" && st.reason === "困毙", "困毙判定（无子可动）", st);

// ---------- 12. 川·长枪贯穿 ----------
function chuanState(turn) {
  return mk([
    [9, 4, "K", "r"], [0, 3, "K", "b"],
    [6, 4, "P", "r", "chuan"], // 川在红兵位
    [5, 4, "P", "r"],          // 己方棋子挡在中间（可贯穿）
    [4, 4, "P", "b"],          // 第 2 格敌子
    [6, 0, "P", "r"],
    [3, 0, "P", "b"],
  ], turn);
}
s = chuanState("r");
s.turnCount = { r: 1, b: 0 };
let chuan = s.board[idx(6, 4)];
ok(XQ.isSkillReady(s, chuan), "川技能初始可用");
let sm = XQ.skillMoves(s, 6, 4).map((m) => m.r + "," + m.c);
ok(sm.includes("4,4"), "川可贯穿中间子打第 2 格");
ok(!sm.includes("5,4"), "第 1 格是己方子，不是技能目标");

// 吃子后原地不动
let r1 = XQ.applySkill(s, { r: 6, c: 4 }, { r: 4, c: 4 }, { landing: "stay" });
ok(r1 && r1.captured && r1.captured.text === "卒", "川技能吃子记录");
ok(r1.state.board[idx(6, 4)] && r1.state.board[idx(6, 4)].char === "chuan", "选择原地：川不动");
ok(r1.state.turn === "b", "技能后回合切换");
ok(XQ.skillMoves(r1.state, 6, 4).length === 0 || r1.state.turn !== "r", "使用后进入冷却（当前非红方回合）");

// 吃子后前进
let r2 = XQ.applySkill(s, { r: 6, c: 4 }, { r: 4, c: 4 }, { landing: "move" });
ok(r2.state.board[idx(4, 4)] && r2.state.board[idx(4, 4)].char === "chuan", "选择前进：川落到目标格");
ok(r2.state.board[idx(6, 4)] === null, "原格清空");

// 冷却：用完后需等 3 个己方回合
let cdState = r1.state; // 已在黑方回合
cdState.turnCount = { r: 1, b: 1 };
ok(XQ.skillCooldownLeft(cdState, cdState.board[idx(6, 4)]) > 0, "使用后冷却>0");
// 模拟红方回合 2/3/4（仍不可用）、回合 5（可用）
[2, 3, 4].forEach(function (n) {
  cdState.turnCount.r = n;
  ok(!XQ.isSkillReady(cdState, cdState.board[idx(6, 4)]), "红方第 " + n + " 回合仍冷却");
});
cdState.turnCount.r = 5;
ok(XQ.isSkillReady(cdState, cdState.board[idx(6, 4)]), "红方第 5 回合冷却结束");

// 技能攻击计入将军：敌方帅在川正前方第 2 格
s = mk([
  [9, 4, "K", "r"],
  [4, 4, "K", "b"],          // 黑将
  [6, 4, "P", "r", "chuan"], // 川
  [5, 4, "B", "r"],          // 中间挡子（相本身不攻击黑将）
], "r");
s.turnCount = { r: 1, b: 0 };
ok(XQ.isInCheck(s, "b"), "川的技能覆盖格计入将军");
s.board[idx(6, 4)].readyTurn = 5; // 冷却中
ok(!XQ.isInCheck(s, "b"), "冷却中的川不构成将军");

// ---------- 13. 染·万花丛中过 ----------
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [7, 1, "C", "r", "ran"], // 染（炮类）
  [5, 1, "P", "r"],        // 炮架
  [4, 1, "P", "b"],        // 目标（隔 1 子）
], "r");
s.turnCount = { r: 1, b: 0 };
let ran = s.board[idx(7, 1)];
ok(XQ.isSkillReady(s, ran), "染技能初始可用");
let rm = XQ.skillMoves(s, 7, 1).map((m) => m.r + "," + m.c);
ok(rm.includes("4,1"), "染的技能目标=炮可吃目标");
// 用技能吃子，强制不落点
let rr = XQ.applySkill(s, { r: 7, c: 1 }, { r: 4, c: 1 }, { landing: "move" });
ok(rr && rr.captured && rr.captured.text === "卒", "染技能吃子");
ok(rr.state.board[idx(7, 1)] && rr.state.board[idx(7, 1)].char === "ran", "染发动技能后留在原地（即使传 move）");
ok(rr.state.board[idx(4, 1)] === null, "目标格清空");
ok(rr.state.turn === "b", "染技能后回合切换");
// 冷却：触发回合 r=1 → 可再用回合 = 1+4+1 = 6
let cs = rr.state;
cs.turnCount = { r: 1, b: 1 };
[2, 3, 4, 5].forEach(function (n) {
  cs.turnCount.r = n;
  ok(!XQ.isSkillReady(cs, cs.board[idx(7, 1)]), "染第 " + n + " 回合仍冷却");
});
cs.turnCount.r = 6;
ok(XQ.isSkillReady(cs, cs.board[idx(7, 1)]), "染第 6 回合冷却结束");

// ---------- 14. 丝·破长空 ----------
// 直线无阻挡：可以按车吃（需发动技能）
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [7, 1, "C", "r", "si"],  // 丝
  [2, 1, "C", "b"],        // 同列目标，中间全空
], "r");
s.turnCount = { r: 1, b: 0 };
let si = s.board[idx(7, 1)];
ok(XQ.isSkillReady(s, si), "丝技能初始可用");
let sim = XQ.skillMoves(s, 7, 1).map((m) => m.r + "," + m.c);
ok(sim.includes("2,1"), "丝可直线无阻挡按车吃");
// 中间隔 1 子时：普通炮吃，技能不可用
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [7, 1, "C", "r", "si"], [5, 1, "P", "r"], [2, 1, "C", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
ok(XQ.skillMoves(s, 7, 1).length === 0, "隔子时不能按车吃");
ok(XQ.legalMovesFrom(s, 7, 1).some((m) => m.r === 2 && m.c === 1 && m.capture), "隔 1 子仍可普通炮吃");
// 发动技能：落到目标格，CD 4（下个可用回合 = 1+4+1 = 6）
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [7, 1, "C", "r", "si"], [2, 1, "C", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let sr = XQ.applySkill(s, { r: 7, c: 1 }, { r: 2, c: 1 }, { landing: "stay" });
ok(sr && sr.captured && sr.captured.text === "炮", "丝技能吃子");
ok(sr.state.board[idx(2, 1)] && sr.state.board[idx(2, 1)].char === "si", "丝落到目标格（强制）");
ok(sr.state.board[idx(7, 1)] === null, "丝原格清空");
[2, 3, 4, 5].forEach(function (n) {
  sr.state.turnCount.r = n;
  ok(!XQ.isSkillReady(sr.state, sr.state.board[idx(2, 1)]), "丝第 " + n + " 回合仍冷却");
});
sr.state.turnCount.r = 6;
ok(XQ.isSkillReady(sr.state, sr.state.board[idx(2, 1)]), "丝第 6 回合冷却结束");

// 丝就绪时按车攻击计入将军；冷却后不计
s = mk([
  [9, 4, "K", "r"],
  [4, 4, "K", "b"],
  [7, 4, "C", "r", "si"],
], "r");
s.turnCount = { r: 1, b: 0 };
ok(XQ.isInCheck(s, "b"), "丝就绪时直线无阻挡可将军");
s.board[idx(7, 4)].readyTurn = 5;
ok(!XQ.isInCheck(s, "b"), "丝冷却时不构成将军");

// ---------- 15. 枫·越障 ----------
// 越 1 个己方棋子 → CD 2
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [9, 0, "R", "r", "feng"], // 枫
  [8, 0, "P", "r"],         // 己方棋子挡路
], "r");
s.turnCount = { r: 1, b: 0 };
let feng = s.board[idx(9, 0)];
ok(XQ.isSkillReady(s, feng), "枫技能初始可用");
let fm = XQ.skillMoves(s, 9, 0);
ok(fm.some((m) => m.r === 7 && m.c === 0 && m.crossed === 1), "越 1 子可落到第 2 格");
ok(fm.some((m) => m.r === 6 && m.c === 0 && m.crossed === 1), "越 1 子可继续落到更远空格");
ok(!fm.some((m) => m.r === 8 && m.c === 0), "不能落到己方棋子格");
// 越 2 子
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [9, 0, "R", "r", "feng"], [8, 0, "P", "r"], [7, 0, "P", "r"],
], "r");
s.turnCount = { r: 1, b: 0 };
fm = XQ.skillMoves(s, 9, 0);
ok(fm.some((m) => m.r === 6 && m.c === 0 && m.crossed === 2), "越 2 子计数正确");
// 敌方棋子阻挡
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [9, 0, "R", "r", "feng"], [8, 0, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
fm = XQ.skillMoves(s, 9, 0);
ok(!fm.some((m) => m.c === 0 && m.r < 9), "敌方棋子阻挡，不能越过");
// 发动：越 1 子 → CD 2（下个可用回合 = 1+2+1 = 4）
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [9, 0, "R", "r", "feng"], [8, 0, "P", "r"],
], "r");
s.turnCount = { r: 1, b: 0 };
let fr = XQ.applySkill(s, { r: 9, c: 0 }, { r: 7, c: 0 }, {});
ok(fr && fr.cd === 2, "越 1 子 CD=2");
ok(fr.state.board[idx(7, 0)] && fr.state.board[idx(7, 0)].char === "feng", "枫落到目标格");
ok(fr.state.board[idx(9, 0)] === null, "枫原格清空");
[2, 3].forEach(function (n) {
  fr.state.turnCount.r = n;
  ok(!XQ.isSkillReady(fr.state, fr.state.board[idx(7, 0)]), "枫第 " + n + " 回合仍冷却");
});
fr.state.turnCount.r = 4;
ok(XQ.isSkillReady(fr.state, fr.state.board[idx(7, 0)]), "枫第 4 回合冷却结束");
// 越 2 子 → CD 3（下个可用回合 = 5）
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [9, 0, "R", "r", "feng"], [8, 0, "P", "r"], [7, 0, "P", "r"],
], "r");
s.turnCount = { r: 1, b: 0 };
let fr2 = XQ.applySkill(s, { r: 9, c: 0 }, { r: 6, c: 0 }, {});
ok(fr2 && fr2.cd === 3, "越 2 子 CD=3");
fr2.state.turnCount.r = 5;
ok(XQ.isSkillReady(fr2.state, fr2.state.board[idx(6, 0)]), "越 2 子后第 5 回合可用");

// ---------- 16. 青·青冥剑术 ----------
// 吃子后沿原路退一格（朝己方方向越界→只有原路可选）
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [9, 0, "R", "r", "qing"], [9, 3, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let qo = XQ.qingOptions(s, { r: 9, c: 0 }, { r: 9, c: 3 });
ok(qo.length === 1 && qo[0].r === 9 && qo[0].c === 2 && qo[0].dir === "origin", "青：原路退回一格");
ok(XQ.skillMoves(s, 9, 0).some((m) => m.r === 9 && m.c === 3 && m.second), "青的技能目标=可吃目标");
let qr = XQ.applySkill(s, { r: 9, c: 0 }, { r: 9, c: 3 }, { step: { r: 9, c: 2 } });
ok(qr && qr.captured && qr.captured.text === "卒", "青技能第一段吃子");
ok(qr.state.board[idx(9, 2)] && qr.state.board[idx(9, 2)].char === "qing", "青第二段退到 (9,2)");
ok(qr.state.board[idx(9, 3)] === null, "目标格清空");
ok(qr.cd === 4, "青 CD=4");
// 两方向指向同一格时去重（向前吃子）
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 0, "R", "r", "qing"], [2, 0, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
qo = XQ.qingOptions(s, { r: 5, c: 0 }, { r: 2, c: 0 });
ok(qo.length === 1 && qo[0].r === 3 && qo[0].c === 0, "青：前吃时两方向重合，去重为一格");
// 两个方向都可用
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 3, "R", "r", "qing"], [5, 5, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
qo = XQ.qingOptions(s, { r: 5, c: 3 }, { r: 5, c: 5 });
ok(qo.length === 2, "青：原路/己方两个方向都可用");
// 退回格有己方棋子 → 该方向不可选；两方向都不可选 → 技能不可发动
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 3, "R", "r", "qing"], [5, 5, "P", "b"], [5, 4, "P", "r"], [6, 5, "P", "r"],
], "r");
s.turnCount = { r: 1, b: 0 };
ok(XQ.qingOptions(s, { r: 5, c: 3 }, { r: 5, c: 5 }).length === 0, "两方向都被己方占据");
ok(XQ.skillMoves(s, 5, 3).length === 0, "此时技能不可发动（普通吃子仍可）");
// 第二段可以再吃一子（朝己方方向那一格有敌子）
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 3, "R", "r", "qing"], [5, 5, "P", "b"], [6, 5, "C", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let qr2 = XQ.applySkill(s, { r: 5, c: 3 }, { r: 5, c: 5 }, { step: { r: 6, c: 5 } });
ok(qr2 && qr2.state.captured.length === 2, "青第二段再吃一子（共吃 2 子）");
ok(qr2.state.board[idx(6, 5)].char === "qing", "青落在第二段落点");
// CD 4：第 2~5 回合冷却，第 6 回合恢复
qr.state.turnCount.r = 5;
ok(!XQ.isSkillReady(qr.state, qr.state.board[idx(9, 2)]), "青第 5 回合仍冷却");
qr.state.turnCount.r = 6;
ok(XQ.isSkillReady(qr.state, qr.state.board[idx(9, 2)]), "青第 6 回合冷却结束");

// ---------- 17. 骥·列阵 ----------
// 斜邻友军移到正交格（两个落点都为空）
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 4, "N", "r", "ji"], [4, 3, "P", "r"],
], "r");
s.turnCount = { r: 1, b: 0 };
let ji = s.board[idx(5, 4)];
ok(XQ.isSkillReady(s, ji), "骥技能初始可用");
let jc = XQ.jiCandidates(s, 5, 4);
ok(jc.length === 1 && jc[0].r === 4 && jc[0].c === 3, "可选中斜邻友军");
let jo = XQ.jiOptions(s, { r: 5, c: 4 }, { r: 4, c: 3 });
ok(jo.length === 2, "两个正交落点都可用");
ok(jo.some((o) => o.r === 4 && o.c === 4) && jo.some((o) => o.r === 5 && o.c === 3), "落点坐标正确");
// 落点有敌子 → 可吃；有己子 → 该方向不可选
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 4, "N", "r", "ji"], [4, 3, "P", "r"], [4, 4, "P", "b"], [5, 3, "P", "r"],
], "r");
s.turnCount = { r: 1, b: 0 };
jo = XQ.jiOptions(s, { r: 5, c: 4 }, { r: 4, c: 3 });
ok(jo.length === 1 && jo[0].r === 4 && jo[0].c === 4 && jo[0].capture, "敌子格可吃、己子格不可选");
// 相不能过河：落在对方半场不可选
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [4, 3, "N", "r", "ji"], [5, 2, "B", "r"],
], "r");
s.turnCount = { r: 1, b: 0 };
jo = XQ.jiOptions(s, { r: 4, c: 3 }, { r: 5, c: 2 });
ok(jo.length === 1 && jo[0].r === 5 && jo[0].c === 3, "相：过河落点不可选");
// 士不能出九宫
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [7, 2, "N", "r", "ji"], [8, 3, "A", "r"],
], "r");
s.turnCount = { r: 1, b: 0 };
jo = XQ.jiOptions(s, { r: 7, c: 2 }, { r: 8, c: 3 });
ok(jo.length === 1 && jo[0].r === 7 && jo[0].c === 3, "士：出九宫落点不可选");
// 发动：友军移动、骥不动、可吃子、CD 3（下个可用回合 = 1+3+1 = 5）
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 4, "N", "r", "ji"], [4, 3, "P", "r"], [4, 4, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let jr = XQ.applyJiSkill(s, { r: 5, c: 4 }, { r: 4, c: 3 }, { r: 4, c: 4 });
ok(jr && jr.captured && jr.captured.text === "卒", "列阵：友军吃子");
ok(jr.state.board[idx(4, 4)].type === "P" && jr.state.board[idx(4, 4)].color === "r", "友军落到目标格");
ok(jr.state.board[idx(4, 3)] === null, "友军原格清空");
ok(jr.state.board[idx(5, 4)].char === "ji", "骥自己不动");
[2, 3, 4].forEach(function (n) {
  jr.state.turnCount.r = n;
  ok(!XQ.isSkillReady(jr.state, jr.state.board[idx(5, 4)]), "骥第 " + n + " 回合仍冷却");
});
jr.state.turnCount.r = 5;
ok(XQ.isSkillReady(jr.state, jr.state.board[idx(5, 4)]), "骥第 5 回合冷却结束");
// 只校验终局：移动后暴露己方帅 → 不可发动
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [2, 4, "R", "b"], [5, 4, "R", "r"],
  [4, 3, "N", "r", "ji"],
], "r");
s.turnCount = { r: 1, b: 0 };
ok(XQ.applyJiSkill(s, { r: 4, c: 3 }, { r: 5, c: 4 }, { r: 5, c: 3 }) === null, "移动阻止将军的棋子 → 不可发动");
// 过河兵可被拉回
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 4, "N", "r", "ji"], [4, 3, "P", "r"],
], "r");
s.turnCount = { r: 1, b: 0 };
ok(XQ.jiOptions(s, { r: 5, c: 4 }, { r: 4, c: 3 }).length === 2, "兵的落点在任意半场都允许（可拉回）");

// ---------- 18. 鸦·马踏山河 ----------
// 基本：叠到日字落点的己方棋子
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 4, "N", "r", "ya"], [3, 5, "P", "r"],
], "r");
s.turnCount = { r: 1, b: 0 };
let ya = s.board[idx(5, 4)];
ok(XQ.isSkillReady(s, ya), "鸦技能初始可用");
let yt = XQ.stackTargets(s, 5, 4).map((m) => m.r + "," + m.c);
ok(yt.includes("3,5"), "鸦可叠到日字落点的己方棋子");
// 蹩马腿时不能叠
let sb = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 4, "N", "r", "ya"], [3, 5, "P", "r"], [4, 4, "P", "r"],
], "r");
sb.turnCount = { r: 1, b: 0 };
ok(!XQ.stackTargets(sb, 5, 4).some((m) => m.r === 3 && m.c === 5), "蹩马腿时不能叠");
// 发动叠子
let yr = XQ.applyStack(s, { r: 5, c: 4 }, { r: 3, c: 5 });
ok(yr && yr.state.board[idx(3, 5)].char === "ya", "鸦叠到友军上方");
ok(yr.state.board[idx(3, 5)].under && yr.state.board[idx(3, 5)].under.text === "兵", "下层为原友军（休眠）");
ok(yr.state.board[idx(5, 4)] === null, "鸦原格清空");
ok(yr.state.board[idx(3, 5)].mustMove === true, "叠放后下回合强制行动");
ok(yr.state.turn === "b", "叠放后回合切换");
// CD 2：第 2、3 回合冷却，第 4 回合恢复
yr.state.turnCount.r = 3;
ok(!XQ.isSkillReady(yr.state, yr.state.board[idx(3, 5)]), "鸦第 3 回合仍冷却");
yr.state.turnCount.r = 4;
ok(XQ.isSkillReady(yr.state, yr.state.board[idx(3, 5)]), "鸦第 4 回合冷却结束");
// 强制行动：对方走一手后，轮到鸦必须动
let s2 = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 4, "N", "r", "ya"], [3, 5, "P", "r"], [3, 2, "P", "b"],
], "r");
s2.turnCount = { r: 1, b: 0 };
let yr2 = XQ.applyStack(s2, { r: 5, c: 4 }, { r: 3, c: 5 });
let afterBlack = XQ.applyMove(yr2.state, { r: 3, c: 2 }, { r: 4, c: 2 });
ok(XQ.forcedYa(afterBlack.state, "r") !== null, "轮到鸦时进入强制行动状态");
ok(XQ.stackMoveTargets(afterBlack.state, 3, 5).length > 0, "鸦有合法走法（无视蹩马腿）");
// 鸦离开：下层留在原格
let ym = XQ.applyStackMove(afterBlack.state, { r: 3, c: 5 }, { r: 1, c: 4 });
ok(ym && ym.state.board[idx(3, 5)] && ym.state.board[idx(3, 5)].text === "兵", "鸦离开后下层留在原格");
ok(!ym.state.board[idx(3, 5)].under, "下层恢复正常棋子");
ok(ym.state.board[idx(1, 4)].char === "ya", "鸦落到目标格");
ok(ym.state.board[idx(1, 4)].mustMove === false, "强制状态解除");
// 吃叠子格：两子同死
let s3 = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 4, "N", "r", "ya"], [3, 5, "P", "r"], [3, 0, "R", "b"],
], "r");
s3.turnCount = { r: 1, b: 0 };
let yr3 = XQ.applyStack(s3, { r: 5, c: 4 }, { r: 3, c: 5 });
let killStack = XQ.applyMove(yr3.state, { r: 3, c: 0 }, { r: 3, c: 5 });
ok(killStack.state.captured.length === 2, "吃叠子格：鸦与下层两子同死");
// 无路可走：自动解除叠子并回到原格
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [0, 0, "N", "r", "ya"], [2, 1, "P", "r"], [1, 2, "P", "r"], [3, 4, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
s.board[idx(0, 0)].under = XQ.makePiece("P", "r");
s.board[idx(0, 0)].stackOrigin = { r: 2, c: 2 };
s.board[idx(0, 0)].mustMove = true;
let back = XQ.applyMove(s, { r: 3, c: 4 }, { r: 4, c: 4 }); // 黑方走一手，触发红方回合开始处理
ok(back.state.board[idx(2, 2)] && back.state.board[idx(2, 2)].char === "ya", "无路可走：鸦自动回到原格");
ok(!back.state.board[idx(0, 0)].under, "叠子解除，下层留在原格");

// ---------- 19. 零·可视零界 + 零的走法 ----------
// 零的走法：过河前只能向前；过河后多两个前斜格；到底线只能左右
s = mk([[9, 4, "K", "r"], [0, 3, "K", "b"], [6, 4, "P", "r", "ling"]], "r");
s.turnCount = { r: 1, b: 0 };
let lm0 = XQ.legalMovesFrom(s, 6, 4).map((m) => m.r + "," + m.c);
ok(lm0.length === 1 && lm0[0] === "5,4", "零过河前只能向前一格");
s = mk([[9, 4, "K", "r"], [0, 3, "K", "b"], [4, 4, "P", "r", "ling"]], "r");
s.turnCount = { r: 1, b: 0 };
let lm1 = XQ.legalMovesFrom(s, 4, 4).map((m) => m.r + "," + m.c);
["3,4", "4,3", "4,5", "3,3", "3,5"].forEach(function (k) {
  ok(lm1.includes(k), "零过河后可走 " + k);
});
ok(lm1.length === 5, "零过河后共 5 个走法");
s = mk([[9, 4, "K", "r"], [0, 3, "K", "b"], [0, 4, "P", "r", "ling"]], "r");
s.turnCount = { r: 1, b: 0 };
let lm2 = XQ.legalMovesFrom(s, 0, 4).map((m) => m.r + "," + m.c);
ok(lm2.length === 2 && lm2.includes("0,3") && lm2.includes("0,5"), "零到底线只能左右移动");
// 前斜格计入可击杀范围（可将军）
s = mk([[9, 4, "K", "r"], [3, 3, "K", "b"], [4, 4, "P", "r", "ling"]], "r");
s.turnCount = { r: 1, b: 0 };
ok(XQ.isInCheck(s, "b"), "零的前斜格计入可击杀范围");
// 叠载条件
s = mk([[9, 4, "K", "r"], [0, 3, "K", "b"], [6, 4, "P", "r", "ling"], [5, 4, "P", "r"]], "r");
s.turnCount = { r: 1, b: 0 };
ok(XQ.zeroTargets(s, 6, 4).length === 1, "正前方一格的己方棋子可作为载子");
s = mk([[9, 4, "K", "r"], [0, 3, "K", "b"], [6, 4, "P", "r", "ling"], [5, 4, "K", "r"]], "r");
s.turnCount = { r: 1, b: 0 };
ok(XQ.zeroTargets(s, 6, 4).length === 0, "帅/将不能作为载子");
// 叠放：载子不占格、载子休眠
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [6, 4, "P", "r", "ling"], [5, 4, "P", "r"], [8, 0, "P", "r"], [3, 0, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let zr = XQ.applyZeroStack(s, { r: 6, c: 4 });
ok(zr && zr.state.board[idx(5, 4)] === null, "载子不占格（休眠）");
ok(zr.state.board[idx(6, 4)].carry && zr.state.board[idx(6, 4)].carry.text === "兵", "载子叠在零身上");
ok(zr.state.turn === "b", "叠放后回合切换");
ok(zr.state.turnCount.r === 1, "叠放当回合不落地");
// 叠放期间不能再次发动
ok(XQ.zeroTargets(zr.state, 6, 4).length === 0, "承载期间不能再次发动");
// 下一个己方回合：零不移动 → 回合结束时自动落地
let zr2 = XQ.applyMove(zr.state, { r: 3, c: 0 }, { r: 4, c: 0 }); // 黑方走
let zr3 = XQ.applyMove(zr2.state, { r: 8, c: 0 }, { r: 7, c: 0 }); // 红方走另一子
ok(zr3.state.board[idx(5, 4)] && zr3.state.board[idx(5, 4)].text === "兵", "零未移动：回合结束自动落地");
ok(zr3.state.board[idx(6, 4)].carry === null || !zr3.state.board[idx(6, 4)].carry, "落地后清除承载状态");
// 落地后零进入冷却（3 个己方回合）
let zl = zr3.state.board[idx(6, 4)];
ok(!XQ.isSkillReady(zr3.state, zl), "落地后进入冷却");
zr3.state.turnCount.r = 6;
ok(XQ.isSkillReady(zr3.state, zr3.state.board[idx(6, 4)]), "零第 6 回合冷却结束");
// 载子状态移动：落点正前方必须为空；移动后当回合落地
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [6, 4, "P", "r", "ling"], [5, 4, "P", "r"],
  [9, 0, "R", "r"], [0, 0, "R", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let za = XQ.applyZeroStack(s, { r: 6, c: 4 });
// 黑方随便走一手
let zb = XQ.applyMove(za.state, { r: 0, c: 0 }, { r: 1, c: 0 });
// 红方零移动（载子状态）：目标 (5,4) 的正前方 (4,4) 为空 → 合法，移动后立即落地
let zc = XQ.applyMove(zb.state, { r: 6, c: 4 }, { r: 5, c: 4 });
ok(zc.state.board[idx(5, 4)] && zc.state.board[idx(5, 4)].char === "ling", "零（承载中）移动到落点");
ok(zc.state.board[idx(4, 4)] && zc.state.board[idx(4, 4)].text === "兵", "移动后载子落到零正前方");
ok(zc.state.board[idx(5, 4)].carry === null, "落地后承载状态解除");
// 载子状态移动：落点正前方被占 → 该落点不合法
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [6, 4, "P", "r", "ling"], [5, 4, "P", "r"], [4, 4, "P", "b"], [3, 0, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let ze = XQ.applyZeroStack(s, { r: 6, c: 4 });
let ze2 = XQ.applyMove(ze.state, { r: 3, c: 0 }, { r: 4, c: 0 }); // 黑方走，轮到红
let zeMoves = XQ.legalMovesFrom(ze2.state, 6, 4).map((m) => m.r + "," + m.c);
ok(!zeMoves.includes("5,4"), "落点正前方有子：零不能走到该落点");
ok(ze2.state.board[idx(6, 4)].carry !== null, "承载状态保持");
// 被吃：零与载子同死
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [6, 4, "P", "r", "ling"], [5, 4, "P", "r"], [3, 4, "R", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let zk = XQ.applyZeroStack(s, { r: 6, c: 4 });
let zkilled = XQ.applyMove(zk.state, { r: 3, c: 4 }, { r: 6, c: 4 });
ok(zkilled.state.captured.length === 2, "零被吃：载子一并死亡");
ok(zkilled.state.captured.some((x) => x.char === "ling") && zkilled.state.captured.some((x) => x.text === "兵"), "死亡区同时包含零与载子");

// ---------- 20. 本次更新：开局CD / 双方选人 / 染延迟 / 零禁吃 / 复活 / 鸦应将 ----------
// 开局全角色技能 CD 3
s = XQ.createInitialState(["chuan"]);
let ini = s.board[idx(6, 0)];
ok(ini.char === "chuan" && ini.readyTurn === 4, "开局角色技能初始 CD 3（第 4 回合可用）");
ok(!XQ.isSkillReady(s, ini), "第 1 回合不可用");
s.turnCount.r = 4;
ok(XQ.isSkillReady(s, s.board[idx(6, 0)]), "第 4 回合可用");
// 双方独立选人 + 指定替换位置
s = XQ.createInitialState({ r: [{ key: "chuan", slot: 4 }], b: [{ key: "ling", slot: 0 }] });
ok(s.board[idx(6, 8)].char === "chuan", "红方川替换指定位置（6,8）");
ok(s.board[idx(3, 0)].char === "ling", "黑方零替换指定位置（3,0）");
ok(!s.board[idx(6, 0)].char, "其他位置保持基础棋子");
// 染：技能释放后下一己方回合不能行动
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [7, 1, "C", "r", "ran"], [5, 1, "P", "r"], [4, 1, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let ranUse = XQ.applySkill(s, { r: 7, c: 1 }, { r: 4, c: 1 }, {});
ranUse.state.turnCount.r = 2;
ok(XQ.legalMovesFrom(ranUse.state, 7, 1).length === 0, "染释放技能后下一己方回合不能行动");
ranUse.state.turnCount.r = 3;
ranUse.state.turn = "r";
ok(XQ.legalMovesFrom(ranUse.state, 7, 1).length > 0, "染第 3 回合恢复正常");
// 零：载子后不能吃子
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [6, 4, "P", "r", "ling"], [5, 4, "P", "r"], [5, 3, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let zc0 = XQ.applyZeroStack(s, { r: 6, c: 4 });
let zc1 = XQ.applyMove(zc0.state, { r: 5, c: 3 }, { r: 5, c: 4 });
ok(XQ.zeroMoveOk(zc1.state, zc1.state.board[idx(6, 4)], { r: 5, c: 4 }) === false, "零载子后不能吃子");
ok(XQ.legalMovesFrom(zc1.state, 6, 4).length === 0, "载子时前方为敌子：无合法走法");
// 复活
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [6, 0, "P", "r", "chuan"], [2, 0, "R", "b"], [6, 2, "P", "r"], [6, 4, "P", "r"],
], "r");
s.turnCount = { r: 1, b: 0 };
let gone = XQ.applyMove(s, { r: 2, c: 0 }, { r: 6, c: 0 });
ok(gone.state.captured.some((p) => p.char === "chuan"), "角色阵亡进入死亡区");
ok(XQ.reviveCandidates(gone.state, "r").length === 0, "等待期内不能复活");
gone.state.turnCount.r = 4;
ok(XQ.reviveCandidates(gone.state, "r").length === 1, "第 3 个己方回合起可复活");
ok(XQ.reviveTargets(gone.state, "r").length > 0, "存在可替换的基础棋子");
let rvd = XQ.applyRevive(gone.state, "chuan", { r: 6, c: 2 });
ok(rvd && rvd.state.board[idx(6, 2)].char === "chuan", "复活替换成功");
ok(rvd.state.captured.some((p) => p.text === "兵"), "被替换的基础棋子进死亡区");
ok(XQ.reviveCandidates(rvd.state, "r").length === 0, "每个角色限复活 1 次");
// 鸦：应将只解除本回合，叠子保留；下一回合恢复强制
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 4, "N", "r", "ya"], [3, 5, "P", "r"], [8, 0, "R", "b"], [0, 0, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let ya0 = XQ.applyStack(s, { r: 5, c: 4 }, { r: 3, c: 5 });
let ya1 = XQ.applyMove(ya0.state, { r: 8, c: 0 }, { r: 8, c: 4 }); // 黑车将
ok(ya1.state.turn === "r" && XQ.forcedYaActive(ya1.state, "r") === null, "被将军：强制行动本回合解除");
ok(XQ.forcedYa(ya1.state, "r") !== null && XQ.forcedYa(ya1.state, "r").p.mustMove === true, "叠子与强制标记保留");
let ya2 = XQ.applyMove(ya1.state, { r: 9, c: 4 }, { r: 9, c: 5 }); // 红帅避将（避开照面）
let ya3 = XQ.applyMove(ya2.state, { r: 0, c: 0 }, { r: 1, c: 0 }); // 黑方走
ok(XQ.forcedYaActive(ya3.state, "r") !== null, "下一回合强制行动恢复");
// 鸦：原格被敌占 → 可直接走回吃子
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 4, "N", "r", "ya"], [3, 5, "P", "r"], [5, 0, "R", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let yb0 = XQ.applyStack(s, { r: 5, c: 4 }, { r: 3, c: 5 });
let yb1 = XQ.applyMove(yb0.state, { r: 5, c: 0 }, { r: 5, c: 4 }); // 黑车占原格
let ybMoves = XQ.stackMoveTargets(yb1.state, 3, 5).map((m) => m.r + "," + m.c);
ok(ybMoves.includes("5,4"), "原格被敌占：鸦可直接走回吃子");

// ---------- 21. v1.3 修复回归 ----------
// 1) 染被封锁期不参与将军判定
s = mk([
  [9, 4, "K", "r"], [1, 1, "K", "b"],
  [5, 1, "C", "r", "ran"], [3, 1, "P", "r"],
  [5, 2, "P", "b"], [5, 3, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
ok(XQ.isInCheck(s, "b"), "（前置）染就绪时可以将军");
let ranChk = XQ.applySkill(s, { r: 5, c: 1 }, { r: 5, c: 3 }, {});
ok(ranChk !== null, "染可发动技能");
ok(!XQ.isInCheck(ranChk.state, "b"), "染被封锁期不构成将军（不触发挡将）");
ranChk.state.turnCount.r = 2;
// 被封锁的回合内：红方走完后轮到黑方时仍按可击杀范围计算（染下回合可发动）——见下一条
ranChk.state.turnCount.r = 3;
ok(XQ.isInCheck(ranChk.state, "b"), "封锁结束恢复攻击范围");
// 2) 技能不得无视将军：被将军时非法技能不可发动
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"], [9, 0, "R", "b"],
  [7, 1, "C", "r", "si"], [4, 1, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
ok(XQ.isInCheck(s, "r"), "（前置）红方被将军");
ok(XQ.applySkill(s, { r: 7, c: 1 }, { r: 4, c: 1 }, {}) === null, "被将军时不能发动不解将的技能");
// 3) 悔棋回滚不污染复活状态（快照深拷贝）
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [6, 2, "P", "r"], [6, 0, "P", "r"],
], "r");
s.turnCount = { r: 4, b: 1 };
let deadChuan = XQ.makePiece("P", "r", "chuan");
deadChuan.reviveAt = 0;
s.captured.push(deadChuan);
let snap = XQ.cloneState(s);
let rev1 = XQ.applyRevive(s, "chuan", { r: 6, c: 2 });
ok(rev1 && rev1.state.reviveUsed["r|chuan"], "复活后局面记录已复活");
ok(!snap.captured[0].reviveUsed, "快照中的死亡角色未被标记复活（悔棋可再次复活）");
ok(XQ.reviveCandidates(snap, "r").length === 1, "回滚后仍可复活");
// 4) 强制行动鸦的回合不能复活
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 4, "N", "r", "ya"], [3, 5, "P", "r"], [6, 2, "P", "r"], [2, 0, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let deadChuan2 = XQ.makePiece("P", "r", "chuan");
deadChuan2.reviveAt = 0;
s.captured.push(deadChuan2);
let stk = XQ.applyStack(s, { r: 5, c: 4 }, { r: 3, c: 5 });
let blackMove = XQ.applyMove(stk.state, { r: 2, c: 0 }, { r: 3, c: 0 });
ok(XQ.forcedYaActive(blackMove.state, "r") !== null, "（前置）进入强制行动鸦回合");
ok(XQ.applyRevive(blackMove.state, "chuan", { r: 6, c: 2 }) === null, "强制行动鸦的回合不能复活");

// 青：相邻吃子时「原路退一格」应可选中（起点即青自己）
s = mk([
  [9, 4, "K", "r"], [0, 3, "K", "b"],
  [5, 5, "R", "r", "qing"], [5, 6, "P", "b"],
], "r");
s.turnCount = { r: 1, b: 0 };
let adj = XQ.qingOptions(s, { r: 5, c: 5 }, { r: 5, c: 6 });
ok(adj.some(function (o) { return o.r === 5 && o.c === 5 && o.dir === "origin"; }), "青相邻吃子时原路退格可用");
ok(adj.some(function (o) { return o.dir === "home"; }), "青相邻吃子时朝己方退格也可用");

console.log("\n结果: " + pass + " 通过, " + fail + " 失败");

process.exit(fail ? 1 : 0);
