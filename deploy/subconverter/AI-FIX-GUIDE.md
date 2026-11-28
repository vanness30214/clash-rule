# 操作手册（给 AI / 给人）：只解除 subconverter 的 ruleset 数量上限

> **这份文档是自包含的。** 执行者不需要任何上下文，按顺序做完即可。
> 目标：把运行 OpenClash 的那台路由器上的 subconverter 容器从「最多 64 条 ruleset」改成「不限」。
>
> 最后更新：2026-11-28 ｜ 已在 iStoreOS 25.12.6 + `ghcr.io/metacubex/subconverter:latest` 上验证

## TL;DR（只想知道要动什么）

1. **找容器 + 记录全部参数**（只读，第 1 节）
2. 如果 `pref.toml` 是**宿主机挂载**进来的 → 改宿主机文件那一行 + `docker restart`，**完事**（第 4 节）
3. 如果没挂载 → 从镜像自带的 `pref.example.toml` 生成 `/root/subconverter/pref.toml`、改那一行、用**原参数**重建容器并**追加**这个挂载（第 6 节）
4. 验证三件事：容器内 grep 到 `max_allowed_rulesets = 0`、`/version` 通、日志里没有 `exceeded`（第 7 节）

全程只改 **1 个参数 + 1 个挂载**。端口、容器名、网络模式、环境变量、别的挂载，一个都不许变。

---

## 0. 你要做什么，以及绝对不许做什么

### 要做的事（只有一件）

把 subconverter 的配置项 `max_allowed_rulesets` 从默认的 **64** 改成 **0**（0 = 不限制），并让它在**容器重建、镜像升级后依然生效**。

### 为什么

`metafenliu.ini` 里每条 `ruleset=` 都算 1 条，当前有 54 条以上。超过 64 条时 subconverter **不会报错**，只会往日志打一句：

```
Ruleset count in external config has exceeded limit.
```

然后**把整份外部配置丢掉**，换成它内置的 ACL4SSR 默认版（13 个策略组）。现象就是「OpenClash 里所有自定义策略组凭空消失」，内核日志无异常，很难查。

### 绝对不要做的事

| 禁止 | 原因 |
| --- | --- |
| ❌ 改端口映射、容器名、网络模式、环境变量、重启策略 | 任何一项变了，OpenClash 的订阅地址就失效 |
| ❌ 删除或修改 `/etc/openclash/**` 下任何文件 | 那是 OpenClash 的配置和已生成的 yaml，跟本次任务无关 |
| ❌ 修改 `metafenliu.ini` 或任何 `*.yaml` 规则文件 | 本次只改 subconverter 的参数 |
| ❌ 重启 OpenClash、动 mihomo 内核 | 除非第 7 步的可选验证要求，且要事先说明 |
| ❌ `docker system prune` / `docker volume prune` / `docker image prune -a` | 会连带删掉别的服务 |
| ❌ 在没记录原容器完整参数的情况下 `docker rm` | 无法精确重建 |
| ❌ 一次改多个东西 | 出问题无法归因 |

**只改一个参数，其他一切保持原样。**

---

## 1. 侦察（全部只读，不改任何东西）

把下面命令跑一遍，把输出全部保留下来。**这一步不要改动任何文件。**

### 1.1 找到容器

```sh
docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}' | grep -iE 'subconverter'
```

**按镜像找，不要按名字猜**（名字可能叫 `Sub2Converter`、`subconverter`、`sub2converter`……）。

如果上面没匹配到，再放宽一次：

```sh
docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}' | grep -i sub
```

> ⚠️ 放宽后很可能同时命中**别的、无关的服务**，例如 `stilleshan/sub`（订阅面板）、
> `xream/sub-store`（Sub-Store）这类。它们的镜像是 `sub` / `sub-store`，**不是 subconverter**。
> 只认镜像名里含 `subconverter` 的那一个。**其余一律不要碰。**

下文用 `$NAME` 代表找到的容器名，`$IMAGE` 代表它的镜像。先设好：

```sh
NAME=<填找到的容器名>
IMAGE=$(docker inspect "$NAME" --format '{{.Config.Image}}')
echo "NAME=$NAME  IMAGE=$IMAGE"
```

#### ⚠️ 如果一个容器都没找到

可能这台设备不是用容器跑的 subconverter，而是装了**原生程序**。先确认：

```sh
ps w | grep -i subconverter | grep -v grep
ls -l /usr/bin/subconverter /usr/sbin/subconverter /etc/subconverter 2>/dev/null
```

如果确认是原生进程在跑 → **停下，不要改，直接报告**：

- 原生部署的配置文件路径、启动脚本、重启方式都因固件而异，本手册不覆盖
- 需要先弄清楚：程序路径、`pref` 配置文件的实际位置、它由哪个 init/服务托管
- 把上面两条命令的输出交回来，再决定怎么做

**不要**因为「找不到容器」就去装一个容器替换它 —— 那会改变端口和启动方式，把 OpenClash 的订阅弄坏。

### 1.2 记录完整参数（重建时照抄）

```sh
docker inspect "$NAME" --format '
名字        : {{.Name}}
镜像        : {{.Config.Image}}
镜像ID      : {{.Image}}
启动命令    : {{json .Config.Cmd}}
Entrypoint  : {{json .Config.Entrypoint}}
环境变量    : {{json .Config.Env}}
端口映射    : {{json .HostConfig.PortBindings}}
网络模式    : {{.HostConfig.NetworkMode}}
重启策略    : {{.HostConfig.RestartPolicy.Name}}
挂载        : {{json .Mounts}}
特权        : {{.HostConfig.Privileged}}
'
```

**把这段输出原样保存到文件里**，重建时逐项对照：

```sh
docker inspect "$NAME" > /root/subconverter-inspect-backup.json
```

### 1.3 看容器现在读的是哪个配置文件、当前值是多少

```sh
# 镜像里的目录长什么样
docker exec "$NAME" sh -c 'ls -la /base 2>/dev/null || ls -la /'

# 有没有 pref 文件，值是多少
docker exec "$NAME" sh -c '
for f in /base/pref.toml /base/pref.ini /base/config/pref.toml /etc/subconverter/pref.toml; do
  [ -f "$f" ] && echo "== $f" && grep -n "max_allowed_rulesets" "$f"
done' 2>/dev/null
```

### 1.4 判断这个 pref 文件是不是宿主机挂进来的

```sh
docker inspect "$NAME" --format '{{range .Mounts}}{{.Type}} | {{.Source}} -> {{.Destination}} | {{.Mode}}{{"\n"}}{{end}}'
```

如果 `Destination` 里有 `/pref.toml` 或 `/pref.ini`，记下它的 `Source`（宿主机路径）和模式（是 `ro` 还是 `rw`）。

### 1.5 判断是不是 docker compose 管理的

```sh
docker inspect "$NAME" --format 'project={{index .Config.Labels "com.docker.compose.project"}} files={{index .Config.Labels "com.docker.compose.project.config_files"}}'
```

- 输出 `project= files=`（两个都空）→ **不是** compose 管理，走第 6 节
- 输出 `project=xxx files=/path/docker-compose.yml` → 由 compose 管理，**不要 `docker rm`**，走第 5 节

### 1.6 镜像里有没有 pref.example.toml（决定用哪种做法）

```sh
docker run --rm --entrypoint /bin/sh "$IMAGE" -c 'ls /base 2>/dev/null || ls / ; echo "---"; grep -n "max_allowed_rulesets" /base/pref.example.toml 2>/dev/null'
```

- 能看到 `pref.example.toml` 且能 grep 到 `max_allowed_rulesets` → 走 **情况 D**（推荐做法）
- 看不到 → 走 **情况 D-alt**（用仓库里现成的 pref.toml）

---

## 2. 按侦察结果选路径

| 侦察结果 | 情况 | 去哪一节 |
| --- | --- | --- |
| 1.3 显示值**已经是 0** | 不需要改 | **第 3 节** |
| 1.4 显示 pref 文件**来自宿主机挂载** | 只改宿主机文件 | **第 4 节** |
| 1.5 显示**由 compose 管理** | 改 compose 文件 | **第 5 节** |
| 其它（普通 `docker run` 容器） | 重建容器，加一个挂载 | **第 6 节** |

> 如果 1.3 里**根本没有 pref 文件**、也没有 `pref.example.toml`（某些非 metacubex 的镜像），
> **停下来报告**：这个镜像可能不叫这个名字的配置项，不能盲改。

---

## 3. 情况 A：已经是不限的，什么都不用做

若 1.3 的输出是 `max_allowed_rulesets = 0`，任务已完成。

再确认一下服务活着，然后直接报告结束：

```sh
curl -s -m 8 http://127.0.0.1:<宿主机端口>/version
```

（端口从 1.2 的「端口映射」里看，形如 `{"25500/tcp":[{"HostPort":"25500"}]}` → 宿主机端口就是 25500）

---

## 4. 情况 B：pref 文件是宿主机挂载进来的

最小改动：**只改宿主机上那个文件，然后重启容器**。不要重建容器。

```sh
HOSTPREF=<1.4 里记录的 Source 路径，例如 /etc/openclash-subconverter/pref.toml>

# 1) 备份
cp -f "$HOSTPREF" "$HOSTPREF.bak.$(date +%Y%m%d%H%M%S)"

# 2) 改这一行（只改这一行）
sed -i -E 's/^max_allowed_rulesets[[:space:]]*=.*/max_allowed_rulesets = 0/' "$HOSTPREF"

# 3) 确认
grep -n '^max_allowed_rulesets' "$HOSTPREF"
# 期望：<行号>:max_allowed_rulesets = 0

# 4) 重启（不是重建）
docker restart "$NAME"
```

然后跳到 **第 7 节验证**。

> 如果这个文件是被 `:ro` 挂载的，宿主机上改完直接 `docker restart` 就生效（容器每次启动重新读）。
> 如果是符号链接或有别的服务在写它，先看清再动手。

---

## 5. 情况 C：容器由 docker compose 管理

```sh
CF=$(docker inspect "$NAME" --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}')
echo "$CF"
```

`$CF` 是 compose 文件路径。备份后编辑它：

```sh
cp -f "$CF" "$CF.bak.$(date +%Y%m%d%H%M%S)"
```

### 5.1 如果 compose 里已经有 `pref.toml` 的 volume 挂载

改宿主机上那个文件即可（同第 4 节的 `sed`），然后：

```sh
docker compose -f "$CF" up -d
```

### 5.2 如果没有挂载

在 `subconverter` 服务下**新增**一个 volume（保留原有所有配置不动）：

```yaml
    volumes:
      - /root/subconverter/pref.toml:/base/pref.toml:ro
```

然后按 **第 6.1 步**生成 `/root/subconverter/pref.toml`，再：

```sh
docker compose -f "$CF" up -d
```

> 注意：`volumes:` 里如果原本就有别的条目（比如 cache 目录），**只追加一行，不要覆盖**。

跳过第 6 节的「重建」，直接到 **第 7 节验证**。

---

## 6. 情况 D：普通 `docker run` 容器 → 加挂载并重建

### 6.1 生成宿主机上的 pref.toml（用**目标镜像自己的**示例，保证设置与它一致）

```sh
mkdir -p /root/subconverter

docker run --rm --entrypoint /bin/sh "$IMAGE" \
  -c 'cat /base/pref.example.toml' > /root/subconverter/pref.toml

sed -i -E 's/^max_allowed_rulesets[[:space:]]*=.*/max_allowed_rulesets = 0/' /root/subconverter/pref.toml
grep -n '^max_allowed_rulesets' /root/subconverter/pref.toml
# 期望：339:max_allowed_rulesets = 0
```

**必须校验**：如果 `grep` 没有输出（说明这个镜像的示例里没有这个键），**停下来**，改用 6.1-alt。

#### 6.1-alt（镜像里没有 `pref.example.toml` 或没有这个键）

用仓库里已经验证过的那份：

```sh
mkdir -p /root/subconverter
curl -fsSL -o /root/subconverter/pref.toml \
  https://raw.githubusercontent.com/vanness30214/clash-rule/main/deploy/subconverter/pref.toml
grep -n '^max_allowed_rulesets' /root/subconverter/pref.toml
# 期望：339:max_allowed_rulesets = 0
```

> 这份文件是 metacubex 官方 `pref.example.toml` 原文 + 仅第 339 行改成 0。
> 用它意味着容器的其他偏好设置会跟随这份文件；如果对方镜像是别的分支，先对比一下再用。

### 6.2 重建容器

**逐项照抄 1.2 记录下来的参数**，唯一新增的是那一个挂载。

用这个模板填空（`<...>` 全部替换成 1.2 里的真实值）：

```sh
# 先记录到文件，便于核对
docker inspect "$NAME" > /root/subconverter-inspect-before.json

docker rm -f "$NAME"

docker run -d \
  --name "<照抄 1.2 的容器名>" \
  --restart <照抄 1.2 的重启策略，通常是 always> \
  <如果 1.2 里是 host 网络，这里加 --network host；否则照抄原来的网络模式> \
  <照抄 1.2 的每一个 -e 环境变量> \
  <照抄 1.2 的每一个 -p 端口映射> \
  <照抄 1.2 的每一个其它 -v 挂载> \
  -v /root/subconverter/pref.toml:/base/pref.toml:ro \
  "<照抄 1.2 的镜像>" \
  <如果 1.2 的 Cmd 不是镜像默认的，照抄；默认就省略>
```

**最容易出错的三个地方，务必核对：**

1. `--network host` —— 原来有就必须有，丢了容器会连不上别的服务
2. `-p` 的宿主端口 —— 必须和原来一致，否则 OpenClash 订阅地址失效
3. 原来的其它 `-v` 挂载 —— 必须全部保留，只**追加**新的一条

### 6.3 一个填好的例子（仅供对照格式，值必须用你自己的）

```sh
docker run -d \
  --name Sub2Converter \
  --restart always \
  -e TZ=Asia/Shanghai \
  -p 25500:25500 \
  -v /root/subconverter/pref.toml:/base/pref.toml:ro \
  ghcr.io/metacubex/subconverter:latest
```

---

## 7. 验证（四关全过才算完成）

```sh
PORT=<宿主机端口，从 1.2 的端口映射里取>
```

### 第一关：容器在跑且不反复重启

```sh
docker ps -a --filter "name=$NAME" --format '{{.Names}}  {{.Status}}  {{.Ports}}'
```

期望：`Up ...`，且没有不断重启（若 `RestartCount` 在涨就是有问题）。

```sh
docker inspect "$NAME" --format 'RestartCount={{.RestartCount}}'
```

### 第二关：容器内的参数确实是 0

```sh
docker exec "$NAME" sh -c 'grep -n "^max_allowed_rulesets" /base/pref.toml'
```

期望：`339:max_allowed_rulesets = 0`

### 第三关：服务活着

```sh
curl -s -m 8 "http://127.0.0.1:$PORT/version"
```

期望：`subconverter v0.9.x-... backend`

### 第四关：日志里没有超限告警

```sh
docker logs "$NAME" 2>&1 | grep -iE 'exceeded|initial .* error' | tail -20
```

期望：**没有** `Ruleset count in external config has exceeded limit.`

### （可选）第五关：端到端确认策略组数量

如果知道这台设备 OpenClash 用的订阅地址（`uci show openclash | grep address`），把它交给本地 subconverter 跑一次，数策略组：

```sh
U=$(uci -q show openclash | grep -o "address='[^']*'" | head -1 | cut -d"'" -f2)
curl -s -m 90 "$U" | grep -c '^  - name:'
```

期望：等于 `metafenliu.ini` 里 `custom_proxy_group=` 的条数（当前 **57**）。
如果是 **13**，说明配置仍被整份丢弃 —— 回到第 1 步重新检查。

### （可选）让新配置真正生效

参数改完只代表「以后转换不会被截断」。如果这台设备的 OpenClash 当前已经在用一份残掉的配置，需要触发一次更新：

```sh
uci -q show openclash | grep config_path     # 先看正在用哪份
/usr/share/openclash/openclash.sh '<配置名，不含 .yaml>' 
```

> ⚠️ 这一步会让 OpenClash 重启，**有几十秒断网**。确认可以接受再做，或者交给用户手动在 LuCI 里点更新。

---

## 8. 回滚

| 走的是哪条路 | 怎么回滚 |
| --- | --- |
| 情况 B（改宿主机文件） | `cp -f <HOSTPREF>.bak.<时间戳> <HOSTPREF> && docker restart "$NAME"` |
| 情况 C（compose） | `cp -f "$CF".bak.<时间戳> "$CF" && docker compose -f "$CF" up -d` |
| 情况 D（重建） | 删掉新容器，按 `/root/subconverter-inspect-before.json` 里的参数原样 `docker run` 一次（去掉新增的那个 `-v`） |

---

## 9. 故障排查

| 现象 | 可能原因 | 处理 |
| --- | --- | --- |
| 容器起来就退出，日志有几行就没了 | `pref.toml` 不完整 / 格式错 | 用 6.1 重新从 `pref.example.toml` 生成；**只写一行 `max_allowed_rulesets = 0` 是不行的，实测服务起不来** |
| `docker exec` 报 `No such file or directory` | 挂载路径和镜像期望的路径不一致 | 看 1.3 的 `ls /base`，把挂载的 `Destination` 改成镜像真正使用的路径 |
| 服务在跑但 OpenClash 连不上 | 端口映射或网络模式没照抄 | 对照 1.2 逐项检查，尤其是 `--network host` |
| 日志仍有 `exceeded` | 改的不是容器实际读取的那份文件 | 1.3 重新确认实际读的路径；确认挂载生效（`docker inspect` 的 `.Mounts`） |
| 转换出来只有 13 个组 | 外部配置被整份丢弃 | 可能是 `config=` 的 URL 404，也可能是限制没生效；先看日志 grep `exceeded` |
| 容器一启动日志就刷 `ERROR` 找不到配置 | 挂载成 `:ro` 但程序要写它 | 改成 `:rw` 再试 |

**任何情况下都不要用 `docker system prune` 之类的一把梭。**

---

## 附录 A：参数记录模板（照着填，重建时逐项对）

```
容器名            :
镜像              :
镜像 ID           :
启动命令(Cmd)     :
Entrypoint        :
环境变量(全部)    :
端口映射(宿主->容器):
网络模式          :
重启策略          :
其它挂载(全部)    :
容器内配置路径    :   (1.3 查到的，通常 /base/pref.toml)
当前 max_allowed_rulesets 值 :
```

## 附录 B：判断「修好了」的一句话标准

> `docker exec "$NAME" sh -c 'grep "^max_allowed_rulesets" /base/pref.toml'` 输出 `= 0`，
> 且 `docker logs "$NAME" | grep -c exceeded` 为 0，
> 且容器重建/重启后这个值仍然是 0（因为它是挂载进来的，不是改在容器里）。

---

## 附录 C：这件事和 `metafenliu.ini` 的关系（背景，不需要执行）

有两道互相独立的防线，**这道只管第二道**：

| 防线 | 在哪 | 管什么 |
| --- | --- | --- |
| 第一道 | `metafenliu.ini` 里 `ruleset=` 总数 ≤ 64（当前 54） | 让**原生** subconverter（公共转换服务、没做本手册的设备）也能正常跑 |
| 第二道 | 本手册（容器参数 = 0，不限） | 本机留余量，以后加规则不用卡着 64 算 |

**做本手册不需要改 ini，也不要改。** 改了反而会破坏第一道防线。
