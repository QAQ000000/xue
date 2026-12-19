---
name: frontend-development
description: 日和学习端 Vue 3 前端开发规范
---

# 前端开发

- 遵循根目录 AGENTS.md 的界面文案约定。关卡已有「继续学习」就不再写「点击继续上次的学习」。练习入口用「错题库」和待练数量即可，无需再介绍错题库的用途。
- 区分操作说明和教学反馈。「重听」旁不必解释如何播放，答错时应保留具体易混点。检查关卡状态变化时是否多出一行重复文字，避免节点或按钮移位。
- 以 `docs/learn.html`、`docs/learn.css` 和 `docs/learn.js` 为视觉与交互基准，迁移时保留绿色主题、柴犬、关卡地图、即时反馈和窄屏底部四栏导航。
- 页面组件放在 `src/learn`，共享数据和 API 类型放在 `src/shared`。课程内容从 API 或可替换的数据适配器读取，禁止把原型 localStorage 模拟数据当生产数据源。
- 手写使用 `src/learn/StrokeBoard.vue` 的 Pointer Events 和 SVG。保留提示、撤销、清空和重播笔顺。内置范字复用 KanjiVG 提取结果。
- 移动端处理 `env(safe-area-inset-bottom)`、虚拟键盘和底部导航遮挡。新增按钮要有可见名称、焦点状态和触摸尺寸。
- 提交前运行 `npm run build`，再用浏览器检查首页、课程学习、专项练习、我的页面和一个答题流程。
