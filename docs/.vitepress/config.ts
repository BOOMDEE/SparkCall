import { defineConfig } from "vitepress";

export default defineConfig({
  lang: "zh-CN",
  title: "SparkCall 文档",
  description: "SparkCall 星火通话：可自行部署的浏览器语音通话应用。",
  cleanUrls: true,
  lastUpdated: true,
  themeConfig: {
    nav: [
      { text: "总览", link: "/" },
      { text: "快速开始", link: "/guide/quick-start" },
      { text: "功能", link: "/guide/features" },
      { text: "开发", link: "/guide/development" },
      { text: "GitHub", link: "https://github.com/BOOMDEE/SparkCall" },
    ],
    sidebar: [
      {
        text: "开始使用",
        items: [
          { text: "项目总览", link: "/" },
          { text: "快速开始", link: "/guide/quick-start" },
          { text: "功能与使用", link: "/guide/features" },
        ],
      },
      {
        text: "理解项目",
        items: [
          { text: "架构与数据边界", link: "/guide/architecture" },
          { text: "配置与密钥", link: "/guide/configuration" },
          { text: "限制与隐私", link: "/guide/limitations" },
        ],
      },
      {
        text: "开发与发布",
        items: [
          { text: "本地开发与测试", link: "/guide/development" },
          { text: "部署说明", link: "/deployment" },
          { text: "现有架构文档", link: "/architecture" },
          { text: "测试说明", link: "/testing" },
        ],
      },
    ],
    search: { provider: "local" },
    socialLinks: [{ icon: "github", link: "https://github.com/BOOMDEE/SparkCall" }],
    footer: {
      message: "SparkCall 开源项目 · 预发布阶段 · Apache-2.0",
      copyright: "Copyright © BOOMDEE",
    },
  },
});
