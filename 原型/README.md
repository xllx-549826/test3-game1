# 原型说明（封闭测试 0.0.6）

直接用浏览器（Edge / Chrome）打开本目录下的 `index.html` 即可试玩，无需安装、无需联网。

## 文件

| 文件 | 说明 |
|---|---|
| `index.html` | 页面结构（选人、棋盘、侧栏、弹窗容器） |
| `style.css` | 全部样式与棋盘/棋子/提示层布局 |
| `rules.js` | 规则引擎（纯逻辑，UMD，浏览器与 Node 共用） |
| `ui.js` | 界面渲染、交互路由、摆盘、AI |
| `board.png` | 棋盘底板（含路/线坐标） |

详细设计见仓库根目录 `README.md`、`docs/设计说明.md`、`docs/代码说明.md`。

## 开发自测

```bash
# 在仓库根目录执行
node tests/test_rules.js    # 规则引擎单测：198 项
node tests/ui_check.js      # UI 自动化回归（需要 Edge）
```

## 调试参数（URL Query，便于复现局面）

- `?autostart=1&noplace=1&red=chuan:0,ran:1&black=ji:1`：自动开局并跳过摆盘（`key:slot`，slot 为该兵种第几个替换位）
- `?pos=6,4,P,r,ling;5,4,P,r;...`：自定义局面（`行,列,类型,颜色,角色`）
- `?turn=b`：指定行棋方；`?dead=r,chuan,3`：死亡区角色（第三个参数为可复活回合）
- `?ai=1&level=hard`：启用 AI（黑方）并指定难度
- 组合参数举例：`index.html?pos=5,5,R,r,qing;5,6,P,b;9,4,K,r;0,3,K,b&sel=5,5`

更多参数见 `docs/代码说明.md` 第 9 节。
