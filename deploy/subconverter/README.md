# Subconverter 部署（解除 64 条 ruleset 上限）

一台设备只需要部署一次，之后升级镜像也不会丢设置。

> **在另一台（不熟悉的）设备上操作，或者要交给 AI 去做？**
> 直接用 [AI-FIX-GUIDE.md](AI-FIX-GUIDE.md) —— 自包含的操作手册：先侦察、按情况分支、
> 只改一个参数一个挂载、四关验证、带回滚。不需要本文件以外的任何上下文。

## 本目录有什么

| 文件 | 用途 |
| --- | --- |
| `docker-compose.yml` | 一键部署用（启动时自动改参数，无额外挂载） |
| `AI-FIX-GUIDE.md` | 给 AI / 陌生设备的操作手册（侦察 → 分支 → 验证 → 回滚） |
| `pref.toml` | 已验证的完整配置（官方示例 + 仅第 339 行改成 0），挂载法或降级方案用 |

## 它解决什么

`subconverter` 的 `max_allowed_rulesets` 出厂默认 **64**，而 `metafenliu.ini` 里每条 `ruleset=` 都算 1 条。超限的后果不是报错，而是 ——

```
日志里只有一句：Ruleset count in external config has exceeded limit.
实际结果：整份配置被换成内置的 ACL4SSR 默认版（13 个组）
```

也就是「所有自定义策略组凭空消失」，而且**没有任何红色报错**。

## 为什么不像以前那样挂载 pref.toml

镜像里其实**没有** `pref.toml`，只有 `pref.example.toml`；没有 `pref.toml` 时它吃内置默认值（64）。

实测过三种写法：

| 写法 | 结果 |
| --- | --- |
| 只写一行 `max_allowed_rulesets = 0` | ❌ 服务起不来（残缺的 TOML 不被接受） |
| 只写 `[advanced]` 表 + 那一行 | ❌ 同上 |
| 官方示例全文 + 改那一行 | ✅ 正常 |

所以本配置的做法是：**启动时把镜像自带的 `pref.example.toml` 复制成 `pref.toml`，再把那一行改成 0**。

好处：

- 不用额外分发一份 9KB 的配置文件，单个 `docker-compose.yml` 就能搬
- 每次 `start` / `restart` / 重建 / 换镜像都会重新执行 → **镜像升级也不会丢设置**
- 改不动就 `exit 1` → 宁可容器起不来，也不要静默退回 64
- 不依赖宿主机上的任何文件，也就没有「忘了把文件拷过去」这种事

## 部署

```sh
mkdir -p /root/subconverter && cd /root/subconverter
# 把 docker-compose.yml 放进来，然后：
docker compose up -d
```

没有 compose 的设备，等价的一条命令：

```sh
docker run -d --name Sub2Converter --restart always \
  -e TZ=Asia/Shanghai \
  -p 25500:25500 \
  ghcr.io/metacubex/subconverter:latest \
  /bin/sh -c "set -e; [ -f /base/pref.toml ] || cp /base/pref.example.toml /base/pref.toml; sed -i -E 's/^max_allowed_rulesets[[:space:]]*=.*/max_allowed_rulesets = 0/' /base/pref.toml; grep -q '^max_allowed_rulesets = 0\$' /base/pref.toml || { echo '[fatal] 拒绝启动' >&2; exit 1; }; echo '[ok] max_allowed_rulesets = 0'; exec subconverter"
```

已经有旧容器的设备（例如当前这台路由器用的是「挂载 pref.toml」的等价做法），要么保持不动，要么：

```sh
docker rm -f Sub2Converter
docker compose up -d
```

## 验证（三条命令，缺一不可）

```sh
# 1. 启动日志里应看到 [ok]
docker logs Sub2Converter 2>&1 | head -3
#    [ok] max_allowed_rulesets = 0（无上限）

# 2. 容器内的参数确认
docker exec Sub2Converter sh -c "grep '^max_allowed_rulesets' /base/pref.toml"
#    max_allowed_rulesets = 0

# 3. 服务本身活着
curl -s http://127.0.0.1:25500/version
#    subconverter v0.9.1-... backend
```

再补一条端到端验证：拿订阅地址转换一次，看策略组数量。

```sh
curl -s "<你的订阅地址>" | grep -c '^  - name:'
# 应该等于 metafenliu.ini 里 custom_proxy_group= 的条数（当前 57）
```

如果这里出来 **13**，说明配置仍然超限或被回退，回来看第 1 步。

## 升级镜像

```sh
docker compose pull
docker compose up -d
```

设置在启动脚本里重新执行，不需要任何手工步骤。

## 和 ini 的 54 条是什么关系

两道互相独立的防线，**两道都保留**：

| 防线 | 作用 |
| --- | --- |
| `metafenliu.ini` 控制 `ruleset=` ≤ 64（当前 54） | 让**原生** subconverter（别人家的、公共转换服务、没有本配置的设备）也能正常跑 |
| 本目录的容器配置（无上限） | 这台设备上留出余量，以后加规则不用卡着 64 算 |

只有第一道防线时，规则一多就会踩线静默降级；只有第二道防线时，换一台没部署本配置的设备就会踩线。两道都有才不会出事。

## 故障排查

| 现象 | 含义 | 处理 |
| --- | --- | --- |
| 容器反复重启，日志有 `[fatal]` | 参数没能改成 0 | 检查镜像版本里 `/base/pref.example.toml` 那一行的键名有没有变 |
| 日志有 `Ruleset count ... exceeded limit` | 限制没生效（回到了 64） | `docker exec` 看 `/base/pref.toml` 里是不是 0；不是就说明有人在容器里改过 |
| 转换出来只有 13 个组 | 外部配置被整份丢弃 | 同上；另外确认 `config=` 的 URL 没写错（404 也会导致这个现象） |
