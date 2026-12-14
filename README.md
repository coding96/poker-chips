# ♠ 德州筹码

朋友聚会用的德州扑克筹码网页：用实体牌发牌，每人用自己的手机打开同一个网址，管理筹码、下注和位置，实时同步。

- 最多 6 人一桌，免注册：输入名字 → 点空位「坐下」
- 4 位房间码 / 邀请链接 `https://你的域名/r/1234`
- 刷新或断网重连自动回到原座位（localStorage 里保存玩家 token）
- 服务器是唯一权威：盲注、行动顺序、最小加注、不足额全下、边池、超额退回、平分余数都由服务器计算
- 撤销上一步、补码、中途入座（下一手加入）、两手之间离座、修改盲注/带入
- 每轮下注结束弹出全屏提示（请发翻牌 / 转牌 / 河牌 / 请亮牌），任意一位玩家点 OK 后所有人进入下一步
- 暂时离席：保留座位和筹码、不发牌；新人可以接手这个座位：继承（座位、筹码、带入、输赢原样保留，只换名字）或拿新筹码（原玩家结算离场，记入结算表）
- 补码过的玩家座位上显示「补码×N」
- 入座时可以填自己的筹码和带入（新开一桌时接着之前的输赢）；每人可在菜单里修改自己的筹码 / 带入
- 两手之间如果全桌盈亏合计不是 0（含已离场的人），会显示提醒
- 声音：每轮结束只在庄位（BTN）手机上响提示音并播报 "Deal the flop" 等；下注时操作者手机用英文播报（Fold / Check / Call / Bet 50 / Raise to 200 / All in）；菜单里可以开关
- 牌桌画面：操作气泡、5 张公共牌位（该发的牌位会闪）、庄家按钮 D、筹码堆（1/5/25/100）、下注/收池/派彩的筹码飞行动画、赢家发光

## 本地运行

需要 Node.js 20 或更高版本。

```bash
npm install
npm start          # http://localhost:3000
npm test           # 单元测试 + 多客户端集成测试
```

同一 Wi-Fi 下的手机可以用 `http://电脑的局域网IP:3000` 访问。

## 目录

| 文件 | 说明 |
| --- | --- |
| `src/engine.js` | 规则引擎（纯函数，无 I/O） |
| `server.js` | Express + Socket.IO，房间、token、撤销历史、广播 |
| `public/` | 前端（原生 HTML/CSS/JS） |
| `test/engine.test.js` | 规则单元测试 |
| `test/integration.test.js` | 启动真实服务器，多个 socket 客户端模拟多台手机 |

## 部署到 Render（免费，支持 WebSocket）

1. **把代码放到 GitHub**：在 <https://github.com/new> 新建一个仓库（Private 也可以），然后在本目录执行：
   ```bash
   git init && git add . && git commit -m "德州筹码"
   git branch -M main
   git remote add origin https://github.com/你的用户名/poker-chips.git
   git push -u origin main
   ```
2. 打开 <https://render.com> → 用 GitHub 账号登录。
3. 右上角 **New +** → **Web Service** → 选择刚才的仓库 → **Connect**。
4. 填写：
   - Runtime：**Node**
   - Build Command：`npm install`
   - Start Command：`npm start`
   - Instance Type：**Free**
5. 点 **Deploy Web Service**，等几分钟状态变成 **Live**，页面左上方的
   `https://poker-chips-xxxx.onrender.com` 就是公网网址。

（也可以用 **New + → Blueprint**，仓库里的 `render.yaml` 会自动填好上面的配置。）

### 免费版的注意事项

- 15 分钟没有访问会休眠，下次打开要等 30–60 秒唤醒。开局前先打开一次网页即可。
- 房间保存在服务器内存里：服务重启或重新部署后房间会消失，重新建一个房间即可。
