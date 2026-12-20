---
name: backend-development
description: 日和 Fastify 与 SQLite 后端开发规范
---

# 后端开发

- Fastify 路由按账号、学习、课程包和后台模块放在 `server/src/`，在 `app.ts` 注册。Drizzle 表结构集中在 `schema.ts`，迁移通过 `db.ts` 的 `migrate()` 执行。
- 所有外部输入在路由边界用 Zod 校验，失败返回明确的 HTTP 状态码和稳定的 `error` 字段。学习记录写入使用幂等 upsert 或唯一约束。
- ZIP 在临时目录完成路径、内容和素材校验，成功后使用 SQLite 事务切换当前包。历史版本继续提供给已开始的关卡。
- 学习写入使用会话用户和 SQLite 记录。新增表或字段时提供迁移，运行 `npm run build` 和 `npm test`。
- 软错误与终局结果共享活动实例，分别幂等写入。草稿校验会话 ID、活动位置、revision 和草稿版本。弱点证据按能力、活动和学习日归并，历史错误原因缺失时保留空值。
