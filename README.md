# 万象放映局 · AI 影像创作台（Vue 3）

> 基于 [q253595422/dsh-imagegen-video](https://github.com/q253595422/dsh-imagegen-video) 的独立 Vue 3 重写版：不依赖 DeepSeek Harness，浏览器打开即可使用。
> 生图、生视频、无限画布、电商套图、服饰穿戴、图片转 PPT、模板库与画廊，都在一个工作台里完成。

![Vue](https://img.shields.io/badge/Vue-3.5-42b883) ![Vite](https://img.shields.io/badge/Vite-6-646cff) ![Node](https://img.shields.io/badge/Node-%E2%89%A520-339933)

## 快速开始

需要 **Node.js 20+**；视频拼接还需要本机 `ffmpeg`（`ffmpeg -version` 可验证）。

```bash
npm install
npm run dev
```

打开 <http://127.0.0.1:5188>。`npm run dev` 会同时启动：

- Vite 前端（5188，热更新）
- 本地 API 服务（8787，同源转发、上传与 ffmpeg 拼接）

生产模式：

```bash
npm run build
npm start
# 打开 http://127.0.0.1:8787
```

可选：`PORT=9000 npm start` 修改生产/API 端口（开发代理固定指向 8787）。

## 首次使用

- 生成前请先到 **设置 → 渠道配置 → 添加渠道**，选择预置或自定义，填写 API 地址、API Key 和模型目录。生成会调用所配置的真实上游服务并消耗其额度。
- 预置了「本地网关」（`http://127.0.0.1:38650/v1`，OpenAI 兼容图像模型）与「HF Space」两个可直接编辑的渠道模板；填入你的密钥或替换成任意兼容网关即可。
- 配置、历史、素材库与画布保存在当前浏览器（localStorage + IndexedDB）；API Key 只存于本机浏览器，经本地 8787 服务转发到上游，不经过任何第三方服务器。
- 历史记录、素材库、画布全部从空状态开始，只显示你真实生成或上传的内容；应用不内置任何假作品、假任务或占位记录。
- **设置 → 数据与诊断** 可导出 JSON 备份、清空全部本地数据、查看失败请求诊断。

## 功能一览

| 模块 | 能力 |
| --- | --- |
| 生图工作台 | 文生图、图生图（多参考图，默认上限 6 张、可在设置或渠道里调整到 20 张）、比例 / 清晰度 / 数量、智能提示词增强、多模型并排对比、历史恢复、下载、全屏预览 |
| 生视频 | 文生视频、图生视频、首尾帧、多参考图；画幅 / 分辨率 / 时长；导演规划预览（离线规则）；异步提交与轮询；视频历史 |
| 无限画布 | 文本 / 图片 / 视频 / 生成配置 / 文件 / 分镜 / 3D 导演台 / 手绘画板节点；拖拽、框选、多选、连线、缩放平移、适应视图、缩略图、撤销重做、复制、置顶置底、锁定、右键菜单、项目切换 |
| 画布 · 生成与编辑 | 配置节点连接提示词与参考图后直接出图/出片；海报编辑（文字与版式叠加，导出新节点）；手绘画板；取尾帧续拍；分镜节点逐镜生成；多选视频用本机 ffmpeg 拼接成片 |
| 3D 导演台 | 场景预设、雾化、角色摆位、机位缩放、导演/机位视角、关键帧时间线、播放与拖动、导出 1280×720 参考图 |
| 素材库 | 瀑布流 / 整齐网格、按类型/模型/比例/标签筛选、搜索、收藏、多选批量标签与移除、详情侧栏、设为参考图、加入画布、复用提示词 |
| 提示词模板库 | 8 个来源共 **3774 条**社区提示词，来源标签、分类、搜索、加载更多、最近使用、替换 / 追加 / 复制，支持宽度拖拽与铺满 |
| 电商套图 | 商品主体图 + 风格参考图，生成 6 张套图计划（主图 / 卖点图 / 场景图 / 细节图 / 对比图 / 白底图），逐张编辑提示词、批量生成、导出清单 |
| 服饰穿戴 | 商品试穿 / 角色搭配；集成 **anhao/ai-pose-gallery-zh 真实参考图库**（人物 1499 / 服装 3224 / 姿势 1439）；搜索、分类 / 来源 / 视角筛选、18+ 默认隐藏、服装多视角切换；也支持本地上传；提交前预览实际发送的参考图与完整提示词 |
| 图片转 PPT | 最多 12 张图片 → 封面 + 内容页大纲，逐页编辑标题/副标题/要点与强调色，导出真正的可编辑 `.pptx`（原生文字、形状、图片参考） |
| 内容套件 | 爆款复刻 / 带货图文 / A+ 详情页：生成视觉模块与发布文案，逐模块或一键生成配图，文案与标签一键复制 |
| 技能工坊 | 提示词润色、图片描述、内容抽取、分镜脚本、套图生成、图片转 PPT；可登记外部技能地址；结果可带入生图工作台 |
| 设置 | 渠道增删改、连接测试、预置目录、`/v1/models` 拉取与自动筛选、图像/视频/文本三类模型目录、默认图像/视频模型、提示词增强独立选模型、参考图容量、数据备份与诊断 |
| 用量与诊断 | 累计生成数、近 7 天柱状图、作品构成环形图、模型使用分布、本次任务状态、失败请求诊断与复制 |

## 服饰穿戴 · 真实参考图库

服饰穿戴模块集成了 [anhao/ai-pose-gallery-zh](https://github.com/anhao/ai-pose-gallery-zh)（原始站点 <https://ai-pose-gallery.anhao.app/>），索引锁定在提交 `488939139c69acfe078372b39d4bd0c457dc060e`：

- 6 份中文索引打包在 `public/outfit-gallery/data/`：姿势 1439 条、人物 1499 条、服装 3224 条（写实 1407 + CharaDB 440 + 动漫 1320 + Shisei 57）。
- 来源：ギア · 写实 / ギア · 动漫 / たき AI · CharaDB / Shisei · 中国历代。
- 支持搜索、分类 / 来源 / 视角筛选、加载更多、多视角服装逐个选择与视角切换；18+ 素材默认隐藏，可手动开启显示。
- 图片**不整库下载**：通过 `/api/outfit-asset` 按需从固定提交的原始地址 / jsDelivr 镜像 / 原始站点拉取，缓存到 `storage/outfit/`，界面只使用同源地址。选中后才在提交生成时读取高分辨率原图。
- 接口只允许白名单图片域名与安全的 `img/`、`thumbs/` 路径，并通过 PNG/JPEG/WebP/GIF/AVIF 魔数校验返回内容。
- 图片版权归各来源原作者所有，不适用本程序代码许可证，请遵循原站使用条款；详见 [NOTICE](./NOTICE)。

## 渠道共用与提示词增强模型

- 一个渠道可以同时服务 **图像生图 / 视频生成 / 提示词增强**，三类模型目录相互独立：`models`、`videoModels`、`textModels`。同一渠道在模型选择器里按任务展示对应目录，互不混用。
- 「添加/编辑渠道」里点击 **从 `/v1/models` 拉取并筛选模型**：经本地代理请求 `{apiUrl}/models`，自动归类为图像 / 视频 / 文本（提示词增强），并过滤 Embedding、TTS、Whisper、Moderation、Realtime 等非生成模型；筛选结果会合并写入对应文本框，可继续手动增删。
- 「设置 → 提示词增强」只从各渠道的 `textModels` 里选渠道和模型；未启用或没有可用文本模型时，工作台「智能增强」自动使用本地规则润色。
- 旧版本里的自由文本 `promptEnhance.model` 会在升级时迁移进所属渠道的 `textModels`。
- 「设默认增强」可把某个渠道的第一个文本模型设为默认增强模型；保存后写入本机 `wanxiang.settings.v2`。
- 「对话模型配置 → 系统提示词预设」提供 4 个预设（默认 · 视觉扩写 / 电影镜头导演 / 商业产品摄影 / 克制扩写）以及「自定义系统提示词」，带**已开启 / 未开启**开关：
  - **开启**：智能增强请求把文本框内容作为 `messages[0]`（`role: "system"`）发给对话模型。
  - **未开启**或内容为空：使用内置默认系统提示词。
  - 预设、自定义文本和开关状态会保存；手动编辑文本后预设自动标记为「自定义」。

## 模型协议适配

| 类型 | 协议族 | 说明 |
| --- | --- | --- |
| 图像 | 通用 OpenAI 兼容 | 文生图走 `/images/generations`；参考图走 `/images/edits` multipart（多张用 `image[]`，经代理保留 boundary） |
| 图像 | Agnes | 统一 `/images/generations`，参考图放 `extra_body.image`，`size` 档位 + `ratio` |
| 图像 | Seedream / 火山方舟 | `image` 数组传参考图，`watermark: false` |
| 图像 | 阿里云百炼 DashScope | 原生 `/services/aigc/multimodal-generation/generation` |
| 图像 | Google Gemini 原生 | `:generateContent`，`responseModalities: ['IMAGE']` |
| 图像 | MiniMax 原生 | `/image_generation`，`response_format: base64` |
| 视频 | Seedance / 火山方舟 | `/contents/generations/tasks` 提交并轮询 |
| 视频 | xAI Grok | `/videos/generations` 提交、`/videos/{id}` 轮询 |
| 视频 | 启航 Wan 3.0 | `/videos/generations` 提交、`/tasks/{id}` 轮询 |
| 视频 | Agnes / MiniMax-H3 / 通用 | `/videos` 提交、`/videos/{id}` 轮询，结果兼容 `url` / `metadata.url` 等字段 |

> 不同网关的请求形状可能略有差异；若上游报 400，请先核对渠道协议与服务商文档。每个模型的真实可用性取决于上游服务。

## 启动后怎么用（30 秒）

1. **普通生图**：先在「设置 → 渠道配置」填好真实渠道，回到「普通生图」输入一句描述 → 开始生成。
2. **图生图**：切到「图生图」，上传参考图 → 输入修改描述 → 生成。
3. **生视频**：切到「生视频」，输入镜头描述 → 可先「预览导演规划」→ 开始生成视频。
4. **无限画布**：顶栏「无限画布」→ 选中生成配置节点 → 点击节点右下角播放按钮，结果自动落成新节点并连线。
5. **模板库**：顶栏「模板库」或任意卡片右上角按钮 → 搜索 3774 条提示词 → 替换并填入。
6. **真实渠道**：设置 → 添加渠道（CloseAI / OpenAI / 火山 / Agnes / 百炼 / MiniMax / xAI / Google / 自定义…）。

## 目录结构

```
.
├─ server.mjs              # 本地服务：/api/proxy、/api/upload、/api/compose、静态托管
├─ scripts/dev.mjs         # 同时拉起 Vite 与本地服务
├─ src/
│  ├─ store.js             # 响应式状态、历史/画廊/画布、生成编排、持久化
│  ├─ lib/
│  │  ├─ api.js            # 上游协议适配、视频轮询、本地导演规划
│  │  ├─ outfitGallery.js  # 服饰图库索引归一化、来源与筛选
│  │  ├─ db.js             # IndexedDB 资产库
│  │  ├─ templates.js      # 3774 条模板懒加载与缓存
│  │  ├─ presets.js        # 渠道预置
│  │  └─ skillPrompts.js   # 技能本地模板
│  ├─ components/          # StudioView、GalleryView、CanvasView、CanvasDialogs、
│  │                       # EcommerceView、OutfitView、PptView、SuiteView、
│  │                       # SkillsView、SettingsView、UsageView、TemplateDrawer 等
│  └─ style.css            # 设计变量与公共样式
├─ public/
│  ├─ templates/           # 8 个来源的提示词 JSON
│  └─ outfit-gallery/data/ # 真实服饰图库索引（固定提交 48893913）
└─ storage/                # 上传素材、拼接成片（运行时生成）
```

## 设计取舍与边界

- 这是面向浏览器独立运行的重写版，**不是原 DSH 插件的源码拷贝**；原插件中依赖 DSH 宿主的 Agent 对话、`/edit_image` 命令、外部重任务技能执行被替换为浏览器端等价入口（技能工坊 / 登记技能 / 结果带入工作台）。
- 3D 导演台为轻量版（CSS 角色摆位 + Canvas 2D 导出），不包含原插件的 WebGL 蒙皮人形与 3D 图库。
- 视频拼接使用本机 ffmpeg，输出 1280×720 / 30fps / H.264 + AAC；当前为硬切顺序拼接，不含时间线裁剪与转场。
- 模板库内容与设计参考来自原项目及其上游来源，版权归原作者所有；代码按 Apache-2.0 发布，详见 [LICENSE](./LICENSE)、[NOTICE](./NOTICE) 与 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## 常见问题

**端口被占用？** 生产服务支持 `PORT=9000 npm start`；开发模式默认 Vite 5188、API 8787。  
**视频拼接提示未检测到 ffmpeg？** 安装 ffmpeg 并确保 `ffmpeg -version` 在终端可用，重启 `npm run dev`。  
**生成结果保存多久？** 存在当前浏览器 IndexedDB / localStorage 中，清除站点数据会清空；请定期在「设置 → 数据与诊断」导出备份。  
**换一台设备能同步吗？** 不会，所有数据仅保存在本机浏览器。
