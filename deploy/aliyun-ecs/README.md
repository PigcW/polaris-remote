# EasyRemote 阿里云 ECS 公网专线 + Coturn P2P 穿透部署指南

包含三个联动容器：
- `easyremote-relay`：信令调度、零 UDP TCP 视频/控制中转、无线副屏移动端页面及 TURN 临时凭证签发
- `caddy`：自动申请 HTTPS/TLS 证书，提供 `wss://` 加密 WebSocket 入口
- `coturn`：标准 RFC TURN/STUN NAT 穿透服务（基于 `--static-auth-secret` 临时 HMAC 凭证，防止被盗用）

## 阿里云安全组放行端口
- **TCP**: `80`, `443`, `3478`, `5349`
- **UDP**: `3478`, `49152-65535`

## 一键启动
```bash
cd deploy/aliyun-ecs
cp .env.example .env
# 修改 EASYREMOTE_DOMAIN 与两个密钥后执行：
bash deploy.sh
```
然后在 EasyRemote 客户端「设置 -> 网络 -> 专线节点」填入 `wss://<你的域名>`、Token 和 `turn:<你的域名>:3478` 即可一键切换与测速。
