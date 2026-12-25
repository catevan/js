// 青龙环境变量同步（Loon）
// 把 Loon 持久化存储里的登录态/变量自动同步到青龙面板环境变量。
// 其他脚本只要把值存进 $persistentStore（key 与青龙环境变量同名，或在插件参数里映射），
// 本脚本定时检查变化，有变化才推送，不需要每个脚本各自写同步逻辑。
//
// 青龙准备：系统设置 → 应用设置 → 添加应用，勾选「环境变量」权限，
// 把面板地址、client_id、client_secret 填到本插件参数里（只填在手机上，不要提交到仓库）。

function parseArgument() {
  var out = {};
  try {
    if (typeof $argument === "object" && $argument) return $argument;
    if (typeof $argument === "string" && $argument) {
      $argument.split("&").forEach(function (pair) {
        var i = pair.indexOf("=");
        if (i > 0) out[pair.slice(0, i)] = decodeURIComponent(pair.slice(i + 1));
      });
    }
  } catch (e) {}
  return out;
}

var arg = parseArgument();
var QL_URL = String(arg.qlUrl || "").replace(/\/+$/, "");
var CLIENT_ID = String(arg.clientId || "");
var CLIENT_SECRET = String(arg.clientSecret || "");
var SYNC_KEYS = String(arg.syncKeys || "jtc_data");
var NOTIFY = arg.notify !== false && arg.notify !== "false";
var FORCE = arg.force === true || arg.force === "true";
var QL_NODE = String(arg.qlNode || "");

function log(msg) { console.log("[青龙同步] " + msg); }
function notify(title, body) {
  if (NOTIFY && typeof $notification !== "undefined") $notification.post(title, "", body);
}
function hash(s) {
  var h = 5381;
  for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16) + ":" + s.length;
}
function request(method, url, headers, body) {
  return new Promise(function (resolve) {
    var opts = { url: url, headers: headers || {}, timeout: 20000 };
    if (QL_NODE) opts.node = QL_NODE;
    if (body !== undefined) opts.body = typeof body === "string" ? body : JSON.stringify(body);
    var fn = $httpClient[method.toLowerCase()];
    fn.call($httpClient, opts, function (error, response, data) {
      resolve({ error: error, status: response ? response.status : 0, data: data || "" });
    });
  });
}
function parseJson(text) { try { return JSON.parse(text); } catch (e) { return null; } }

async function main() {
  if (!QL_URL || !CLIENT_ID || !CLIENT_SECRET) {
    log("未配置青龙地址/client_id/client_secret，请在插件参数里填写");
    notify("青龙同步", "未配置面板地址或应用凭证");
    return;
  }
  // 映射表：storeKey 或 storeKey=ENV_NAME，逗号分隔
  var mappings = SYNC_KEYS.split(",").map(function (s) { return s.trim(); }).filter(Boolean).map(function (s) {
    var i = s.indexOf("=");
    return i > 0 ? { key: s.slice(0, i).trim(), env: s.slice(i + 1).trim() } : { key: s, env: s };
  });
  var state = parseJson($persistentStore.read("ql_sync_state") || "{}") || {};
  var pending = [];
  mappings.forEach(function (m) {
    var value = $persistentStore.read(m.key);
    if (!value) { log(m.key + ": 本地无数据，跳过"); return; }
    if (!FORCE && state[m.env] === hash(value)) { log(m.env + ": 无变化"); return; }
    pending.push({ key: m.key, env: m.env, value: value });
  });
  if (!pending.length) { log("没有需要同步的变量"); return; }

  var tokenRes = await request("GET",
    QL_URL + "/open/auth/token?client_id=" + encodeURIComponent(CLIENT_ID) +
    "&client_secret=" + encodeURIComponent(CLIENT_SECRET));
  var tokenJson = parseJson(tokenRes.data);
  var token = tokenJson && tokenJson.data && tokenJson.data.token;
  if (!token) {
    log("获取青龙 token 失败: HTTP " + tokenRes.status + " error=" + (tokenRes.error || "") + " " + String(tokenRes.data).slice(0, 200) + " url=" + QL_URL);
    notify("青龙同步失败", "获取 token 失败，检查面板地址和应用凭证");
    return;
  }
  var headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  var done = [], failed = [];
  for (var i = 0; i < pending.length; i++) {
    var p = pending[i];
    try {
      var listRes = await request("GET", QL_URL + "/open/envs?searchValue=" + encodeURIComponent(p.env), headers);
      var listJson = parseJson(listRes.data);
      var envs = (listJson && listJson.data) || [];
      var exact = envs.filter(function (e) { return e.name === p.env; });
      var res;
      if (exact.length) {
        if (exact.length > 1) log(p.env + ": 青龙里有 " + exact.length + " 个同名变量，只更新第一个");
        res = await request("PUT", QL_URL + "/open/envs", headers,
          { id: exact[0].id, name: p.env, value: p.value, remarks: "Loon 自动同步" });
      } else {
        res = await request("POST", QL_URL + "/open/envs", headers,
          [{ name: p.env, value: p.value, remarks: "Loon 自动同步" }]);
      }
      var rj = parseJson(res.data);
      if (res.status >= 200 && res.status < 300 && rj && rj.code === 200) {
        state[p.env] = hash(p.value);
        done.push(p.env);
        log(p.env + ": 已同步");
      } else {
        failed.push(p.env);
        log(p.env + ": 同步失败 HTTP " + res.status + " error=" + (res.error || "") + " " + String(res.data).slice(0, 200));
      }
    } catch (e) {
      failed.push(p.env);
      log(p.env + ": 同步异常 " + e);
    }
  }
  $persistentStore.write(JSON.stringify(state), "ql_sync_state");
  if (done.length) notify("青龙同步成功", done.join(", ") + " 已更新到青龙");
  if (failed.length) notify("青龙同步失败", failed.join(", ") + " 同步失败，看脚本日志");
}

main().then(function () { $done(); }).catch(function (e) {
  log("异常: " + ((e && e.stack) || e));
  $done();
});
