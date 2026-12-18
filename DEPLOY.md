# Linux Docker 部署指南（含 SQLite 持久化与公网鉴权）

本应用已支持 **Node 22/24 内置 `node:sqlite`** 服务端持久化与 **单用户访问鉴权**，无需额外安装数据库或原生 C++ 编译依赖。

## 1. 环境要求
- Linux 服务器，已安装 Docker 与 Docker Compose 插件（`docker compose version`）。
- 建议预留足够磁盘空间用于 `./data/storage`（存放 SQLite 数据库与生成的图片/视频）。

## 2. 快速部署

```bash
# 1. 进入项目目录并复制环境变量模板
cp .env.example .env

# 2. 编辑 .env，公网部署务必设置强密码 ACCESS_TOKEN
vim .env

# 3. 构建并后台启动
docker compose up -d --build

# 4. 查看健康状态与日志
docker compose ps
docker compose logs -f
```

验证服务状态：

```bash
curl http://127.0.0.1:8787/api/health
# 预期返回包含："ok":true,"ffmpeg":true,"db":true,"authRequired":true
```

浏览器打开 `http://<服务器IP>:8787`，输入 `.env` 中配置的 `ACCESS_TOKEN` 即可登录工作台。

## 3. 数据持久化与备份

所有运行时数据均挂载在宿主机 `./data/` 下，**重建或升级容器不会丢失数据**：
- `./data/storage/wanxiang.db`：SQLite 主数据库（WAL 模式），存储渠道设置、历史记录、素材库、无限画布、短剧项目、模板库、用量统计与资产索引。
- `./data/storage/uploads/`：上传的参考图与生成的图片文件。
- `./data/storage/videos/`：生成的视频与 `ffmpeg` 拼接成片。
- `./data/skills/`：可编辑的 `SKILL.md` 技能目录（首次启动若为空会自动补齐镜像内置的 7 个短剧技能，不会覆盖后续修改）。

### 备份方式
- **页面一键备份**：进入「设置 → 数据与诊断 → 下载 SQLite 数据库」（后端使用 `VACUUM INTO` 生成一致性热备份，不会锁库或损坏 WAL）。
- **命令行备份**：定期打包 `./data/storage` 与 `./data/skills` 目录即可。

### 旧数据自动迁移
- **服务端旧 JSON**：将旧的 `dramas.json` / `templates.json` 放入 `./data/storage/` 后重启容器，会自动导入 SQLite 并重命名为 `*.migrated.bak`。
- **浏览器旧数据**：首次打开新版且服务端 SQLite 为空时，前端会自动把当前浏览器 `localStorage` 与 `IndexedDB` 中的旧配置、历史与图片上传迁移至服务端。

## 4. 连接宿主机 ComfyUI / 本地网关

容器内 `127.0.0.1` 指向容器自身。连接运行在 Linux 宿主机上的 ComfyUI 时：
1. 宿主机启动 ComfyUI 时添加 `--listen 0.0.0.0`（确保不仅监听 `127.0.0.1`），并放行 `8188` 端口（如仅对 Docker 网段 `172.16.0.0/12` 放行）。
2. 在页面「设置 → ComfyUI 工作流」中将服务地址填写为：
   ```
   http://host.docker.internal:8188
   ```

## 5. Nginx HTTPS 反向代理示例（推荐公网使用）

```nginx
server {
    listen 443 ssl http2;
    server_name studio.example.com;

    ssl_certificate     /etc/nginx/certs/fullchain.pem;
    ssl_certificate_key /etc/nginx/certs/privkey.pem;

    client_max_body_size 100m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 600s;
        proxy_send_timeout 600s;
    }
}
```

## 6. 日常升级

```bash
git pull
docker compose up -d --build
```
