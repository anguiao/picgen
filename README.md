# PicGen

PicGen 是一个在本机浏览器中运行的图片创作工作区。当前可填写新建描述，草稿会自动保存。刷新或关页重开后，输入框会恢复原文并聚焦。同一浏览器也会继续保存关页前尚未送达本机服务的最后一段编辑。

## 开发

使用 Node.js 26 和 pnpm 11。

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

开发和日常使用默认共用项目目录下的 `data/workspace.sqlite`。前端重新构建后，草稿仍可读取。可通过 `PICGEN_DATA_DIR` 指定其他数据目录，通过 `PICGEN_PORT` 和 `PICGEN_WEB_PORT` 分别调整 Hono 和 Vite 的端口。

```sh
PICGEN_DATA_DIR=/tmp/picgen-dev PICGEN_PORT=4300 PICGEN_WEB_PORT=4173 pnpm dev
```

## 验证

```sh
pnpm exec playwright install chromium --only-shell
pnpm test
```

`pnpm test:api` 验证 SQLite 重新打开后的草稿恢复和工作区的部分更新。`pnpm test:browser` 在开发模式中验证填写和刷新，然后用构建产物启动 Hono，在新浏览器页面验证草稿和焦点。两项测试均使用独立数据目录。
