// Sub-Store operator：把「自建住宅」SS 落地节点复制成链式代理节点。
//
// 产出节点名：链式｜SS｜<基础名>
// 同时设置：  dialer-proxy = 🔁 中转选择｜<基础名>-SS
//
// ⚠️ 与 config/metafenliu.ini 的硬约定
//    ini 里必须存在与 dialer-proxy 完全同名的中转选择组，否则 mihomo 会因为
//    dialer-proxy 指向不存在的策略组而拒绝加载整份配置。
//    例：原始落地节点名 [🇺🇸] US-NTT-自建住宅
//        → 生成节点     链式｜SS｜US-NTT-自建住宅
//        → dialer-proxy 🔁 中转选择｜US-NTT-自建住宅-SS
//        → ini 中必须有 custom_proxy_group=🔁 中转选择｜US-NTT-自建住宅-SS`select`...
//    改这里的命名公式，必须同步改 ini 里的组名。
function operator(proxies = [], targetPlatform, context) {
  const LANDING_MARK = /自建住宅/; // 认作「自建住宅落地」的节点名标记
  const CHAIN_MARK = "链式｜"; // 已生成节点的前缀，用于幂等跳过

  // 只有 SS 可以作为链式落地；Trojan 链式落地已弃用
  const ALLOWED_TYPES = new Set(["ss", "shadowsocks"]);
  const PROTOCOL = "SS";

  // 去掉 Sub-Store 追加的方括号前缀，如 [🇺🇸] / [SS]
  function stripBracketPrefix(name) {
    return String(name || "")
      .replace(/^\[[^\]]+\]\s*/, "")
      .trim();
  }

  // 清理落地节点名，得到链式节点的基础名
  function cleanLandingName(name) {
    return stripBracketPrefix(name)
      .replace(/^链式｜/, "")
      .replace(/^(SS|Trojan|VMess|VLESS|Shadowsocks)｜/i, "")
      .replace(/[-_｜\s]*(trojan|ss|shadowsocks)$/i, "")
      .trim();
  }

  const output = Array.isArray(proxies) ? [...proxies] : [];
  const seen = new Set(output.map((p) => stripBracketPrefix(p && p.name)));

  for (const proxy of output.slice()) {
    if (!proxy) continue;

    const name = String(proxy.name || "");
    const type = String(proxy.type || "").toLowerCase();

    if (!LANDING_MARK.test(name)) continue; // 不是自建住宅落地节点
    if (name.includes(CHAIN_MARK)) continue; // 已经是链式节点，避免重复生成
    if (!ALLOWED_TYPES.has(type)) continue; // 只处理 SS

    const baseName = cleanLandingName(name);
    if (!baseName) continue;

    const chainName = `${CHAIN_MARK}${PROTOCOL}｜${baseName}`;
    if (seen.has(chainName)) continue;

    const chain = JSON.parse(JSON.stringify(proxy));
    chain.name = chainName;
    chain["dialer-proxy"] = `🔁 中转选择｜${baseName}-${PROTOCOL}`;
    delete chain["underlying-proxy"];

    output.push(chain);
    seen.add(chainName);
  }

  return output;
}
