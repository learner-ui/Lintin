# Ask 交互回归

| 组件 | default | hover | pointer-down | activated/selected/open | 退出 |
|---|---|---|---|---|---|
| Input | paper、1px line | 无额外 hover | 无缩放/位移 | 点击仅进入输入焦点；键盘 `focus-visible` 为紫边 + 2px、15% ring | blur 后恢复；鼠标点击不能伪造持续 selected |
| Ask | ink、cream；空输入 disabled 50%、不可命中 | enabled 时 ink 90% | 不缩放、不位移 | 输入非空只切 enabled；点击提交属于回答态后续基线 | 清空后回 disabled；loading 另行取证 |
| 建议问题 | 紫色文字、透明 | 150ms 变浅紫 | 与 hover 相同，无缩放/位移 | 2026-09-20实测点击进入独立 `/dashboard/ask/q?q=...` 结果路由，非欢迎态内聊天 | pointer leave 恢复 default |
| History | paper、1px line | 150ms 浅 paper-2 | 与 hover 相同，无缩放/位移 | 点击导航到 `/dashboard/ask/history`，不是 popover；路由打开态由 History 页面承载 | Back/路由离开退出；不存在外部点击关闭 |
| History 行 | 日期元信息 + 问题标题 | 待逐项取证 | 待逐项取证 | 点击导航到独立 answer 路由 | Back/路由离开 |
- 五档回读 `innerWidth/innerHeight`、文档横向 overflow 和本表核心 rect。
- 逐项实测 Input focus/blur、Ask disabled/enabled、建议 hover/leave/down-cancel、History hover/down/navigation/Back。
- 对任何持续态逐项记录鼠标移出、再次点击、外部点击、Escape、失焦和路由改变的退出结果；不存在的退出入口也要明确标注。
- 鼠标、键盘分别测试；触控宽度不伪造 hover。
- 有/无全局播放器各测一次主体底部、移动底栏和 fixed 层避让。
- 欢迎态 DOM 负空间测试禁止旧 Header、模型下拉、说明段落、建议卡和固定配置提示回归。
