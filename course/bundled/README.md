# 五十音课程包

全新安装会自动导入两个 ZIP。启动后在学习地图的「学习阶段」切换平假名和片假名。

| 阶段 | 版本 | 关数 | 发音 | 下载 |
| --- | --- | ---: | ---: | --- |
| 平假名 | v2 | 17 | 119 | [year1-hiragana-v2.zip](year1-hiragana-v2.zip) |
| 片假名 | v1 | 17 | 111 | [year1-katakana-v1.zip](year1-katakana-v1.zip) |

已有学员或课程包的实例保留现状。手动更新时，先[备份数据目录](../../README.md#数据备份与恢复)，进入「管理后台 → 课程管理 → 一年级」，在对应阶段行选择「导入课程包」。直接上传该阶段的 ZIP，确认版本后导入。旧会话仍可读取原版课程。相同内容重复导入不会创建新版本。

## 录音与署名

230 项发音共用 160 个音频文件。149 项使用 Lingua Libre 和 Kanji alive 的真人录音，经 [Kitsunebi](https://www.kitsunebi.study/licenses/#audio) 处理。81 项由 [VOICEVOX:四国めたん](https://zunko.jp/con_ongen_kiyaku.html) 合成。首批 12 条已试听，其他发音仍待人工听审。

分发时请一并保留[逐条来源、署名与许可](../../public/course-audio-credits.txt)，遵守其中列出的录音及合成语音使用条件。应用内可通过「我的 → 设置 → 关于日和 → 开源许可与资源致谢」查看。

## 维护

首次安装前会核对两个 ZIP 的 SHA-256，再用后台导入器校验内容。两个阶段在同一事务中启用。任一包失败，修复后重启即可重试。更新内置版本时，按[课程文档](../README.md)校验并打包，同步更新 [服务端清单](../../server/src/course.ts)、发音署名和[回归测试](../../tests/course-package.test.mjs)。
