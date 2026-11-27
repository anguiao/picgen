# PicGen

PicGen 是一个在本机浏览器中运行的图片创作工作区。输入描述即可用 Flare 生成两张 PNG 候选，点图片放大预览，点「用 A 精修」或「用 B 精修」固定本次创作的底图。

输入修改意见后，Sunburst 会以当前底图生成修改稿，并自动选择修改稿的尺寸与比例。左右对照后点「采用这张」继续从新底图精修，或点「保留底图，改写要求」带着本轮原文另试一次。点底图旁的「导出 PNG」可下载当前底图版本的原始 PNG，保留该版本的像素尺寸。

选定底图后，版本树从初始候选 A、B 展开，同一底图的多次尝试会并列显示。点历史稿可以回看当时的底图、结果和完整指令。点待采用稿可直接回到本轮对照，采用后才会更新当前底图。窄屏会把版本树改为带连线的缩进列表。

新建描述和修改意见会自动保存。重新打开网页会恢复此前回看的历史稿或待采用对照。生成期间关闭网页，重开后会继续等待，或显示已保存的候选与修改稿。本机服务重启时，保持打开的提交页会自动重连。已保存的结果会直接显示，中断的生成会带回原文供手动重试。两张新候选保存成功后，工作区才会切换到新作。

## 开发

使用 Node.js 26 和 pnpm 11。

生成候选和精修需要拥有 Flare 和 Sunburst 模型访问权限的 OpenAI API 密钥。将其放到项目根目录的 `.env.local` 中，变量名为 `OPENAI_API_KEY`，也可以从运行环境传入。开发和日常模式都由本机服务读取密钥。

```sh
pnpm install
pnpm dev
```

打开 [http://127.0.0.1:5173](http://127.0.0.1:5173)。Vite 会把同源的 `/api` 请求转发给监听在 `127.0.0.1:3000` 的 Hono。修改服务端代码后重启 `pnpm dev`。

## 日常使用

```sh
pnpm build
pnpm start
```

打开 [http://127.0.0.1:3000](http://127.0.0.1:3000)。此时同一个 Hono 进程提供页面和 API。

开发和日常使用默认共用项目目录下的 `data/workspace.sqlite` 和 `data/images/`。前端重新构建后，草稿、创作记录和 PNG 仍可读取。每个数据目录同一时间由一个 Hono 服务打开，开发和日常模式可以切换使用。可通过 `PICGEN_DATA_DIR` 指定其他数据目录，通过 `PICGEN_PORT` 和 `PICGEN_WEB_PORT` 分别调整 Hono 和 Vite 的端口。

```sh
PICGEN_DATA_DIR=/tmp/picgen-dev PICGEN_PORT=4300 PICGEN_WEB_PORT=4173 pnpm dev
```

## 验证

```sh
pnpm exec playwright install chromium --only-shell
pnpm test
```

`pnpm test:api` 验证草稿恢复、请求幂等、候选成组保存、服务重启恢复、固定选图和精修版本关系。`pnpm test:browser` 用 Chromium 验证草稿恢复、候选预览、宽窄屏版本树、历史和待采用稿回看、采用以及原始 PNG 下载。两项测试均使用独立数据目录和受控图片，无需 OpenAI API 密钥。
