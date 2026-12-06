# 应用资源

`app.json` 引用本目录的图片，Expo 生成 iOS 和 Android 工程时据此产出平台图标与启动图。

| 文件 | 用途 |
|---|---|
| `icon.png` | 图标源稿（1024×1024，白底蓝色 B 字形加播放三角），iOS 浅色与深色外观共用 |
| `splash-icon.png` | 启动图（仅 B 字形，透明背景；浅色、深色启动页共用） |
| `android-icon-foreground.png` | Android 自适应图标前景，B 字形收进安全区（整体约占画布 53%，四周留白避免被启动器裁切） |
| `android-icon-monochrome.png` | Android 13+ 主题图标（Material You）单层剪影 |
| `ios-icon-tinted.png` | iOS 18 着色外观剪影 |

派生图由 `icon.png` 生成：按已知白底反解半透明边缘的真实颜色，再收进各自安全区，任何底色上都没有白边或黑边。iOS 深色外观显式使用 `icon.png`，阻止系统自动压暗图标产生黑边。更换 `icon.png` 后需重新导出派生图，并同步 `app.json` 的 `android.adaptiveIcon`、`ios.icon` 与 `expo-splash-screen` 配置。
