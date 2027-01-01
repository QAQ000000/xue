# 日和

日和是面向中文母语初学者的日语学习应用。首次启动自动载入平假名、片假名各 17 关和 230 项发音。打开首页，用「学习阶段」切换课程。注册后可以跨设备续学、查看本周打卡和复习错题。

## 用 Docker Compose 启动

安装 Docker 和 Compose 后运行以下命令。已下载源码时，直接在项目根目录执行最后一条。

```sh
git clone https://github.com/QAQ000000/xue.git
cd xue
docker compose up -d --build
```

打开[学习端](http://localhost:3000/)，在「我的」注册账号即可开始。首次构建需下载依赖，之后课程及发音均从本地读取。学习端无需配置管理员或手动导入 ZIP。

需要[管理后台](http://localhost:3000/admin)时，将 `.env.example` 复制为 `.env`，填写 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD`，再运行 `docker compose up -d`。首次创建管理员时密码需至少 12 个字符。[健康检查](http://localhost:3000/api/health)

**已有实例**　检测到学员或已导入的课程时，启动不会自动更换课程。若仍使用两关样课，可从[内置课程包](course/bundled/)下载两个 ZIP，在后台按阶段分别导入。请保留原数据目录，旧会话会继续使用原版本。

更改 `PORT` 可调整宿主机端口。首次建好的管理员账号存放在数据库中，后续启动不会重置密码。学习日历默认使用 `Asia/Shanghai`，可通过 `LEARNING_TIME_ZONE` 调整。通过 HTTPS 反向代理提供服务时，将 `APP_ORIGIN` 设为外部访问源，如 `https://study.example.com`，并设 `SECURE_COOKIES=1`。本地 HTTP 试玩可留空这两项。所有页面和接口由同一 Fastify 服务提供。

## 后台操作

- **课程管理**中先选择年级，使用工具栏弹窗新建或编辑年级与阶段。显示顺序从 1 开始。已有年级和阶段的稳定标识可在编辑弹窗查看。
- **导入课程包**在阶段行打开文件弹窗。选择 ZIP 后点击「首次导入」或「导入并覆盖」。校验失败时可以在原弹窗重选文件，成功后返回当前年级。关闭弹窗可继续操作原列表。
- **用户管理**支持账号、昵称和状态筛选及分页。点击昵称打开详情抽屉，查看基本资料、学习记录和打卡历史。关闭抽屉后保留筛选及页码。在用户行确认停用会立即结束该账号已有会话。

## 本地开发

使用 Node.js 24 和 npm。开发服务默认监听 3000，Vite 默认监听 5173，开发期的 API 代理指向 3000。

```sh
npm ci
npm run dev
# 在另一个终端运行
npm run dev:client
```

生产构建和验收命令如下。浏览器回归默认使用本机 Chrome，也可用 `HIYORI_CHROME_CHANNEL` 指定已安装的其他 Chromium 通道。测试使用临时 SQLite，不会把测试用户写入日常数据。

```sh
npm run build
npm test
npm run check:course
node --import tsx course/authoring/generate.ts --check
npm run test:browser
```

如需检查生产构建，运行 `npm start` 后访问 3000。正式课程包格式、试玩和审核流程见 [课程文档](course/README.md)。整体进度见 [开发进度](DEVELOPMENT_PROGRESS.md)。

学习端通过 `PUT /api/study/session` 保存学习进度。仍调用旧接口 `POST /api/events` 的客户端必须为每次真实作答提供独立的 `eventId`（1 至 128 个字符），重发同一次作答时复用该值。缺少标识或标识为空时返回 HTTP 400，不记录学习事件和打卡。

## 数据备份与恢复

整个 `data/` 目录是一个备份单元，包含 SQLite、课程的在用和历史版本及其素材。使用 `HIYORI_DATA_DIR` 时，以该配置指向的宿主机目录为准。

备份时先运行 `docker compose stop`，复制整个数据目录到带日期的备份目录，再运行 `docker compose up -d`。如果使用原生 Node，则先正常停止 Node 进程再复制。首次备份可以在另一个目录部署并用不同端口演练恢复。

恢复时停止服务，将当前数据目录移到备用位置，再把完整备份复制到原数据路径，随后启动。打开 `/api/health`，登录核对已有进度、打卡和阶段版本，并播放一项已导入的素材。进行中的关卡可能仍引用历史版本，备份和恢复时需同时保留这些素材。

`.env` 和备份都可能包含敏感配置或个人学习记录，保存在 Git 之外。

## 笔顺数据

随应用提供的范字路径来自 KanjiVG r20260714，作者 Ulrich Apel。项目使用 `scripts/strokes.py` 提取路径，并调整展示线宽及动画。提取后的改编数据沿用 CC BY-SA 3.0 授权。[KanjiVG 数据来源](https://github.com/KanjiVG/kanjivg/releases/tag/r20260714) · [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)
