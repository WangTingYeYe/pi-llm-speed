# Pi LLM Speed

[GitHub 源码 / Source: WangTingYeYe/pi-llm-speed](https://github.com/WangTingYeYe/pi-llm-speed) · [问题反馈 / Issues](https://github.com/WangTingYeYe/pi-llm-speed/issues) · [npm](https://www.npmjs.com/package/pi-llm-speed)

Switch Codex subscription service tiers in [Pi](https://pi.dev/) with `/fast` (⚡) and `/ultrafast` (⚡⚡). Add `project` or `global` to set defaults beyond the current session. Use `/speed` to inspect settings, `/speed standard` to request the standard tier, and `/speed inherit` to clear an override. The extension uses Pi's existing `openai-codex` login and leaves the model and reasoning effort unchanged.

在 Pi 里切换 Codex 订阅模型的服务档位。插件复用 Pi 已登录的 `openai-codex`，不读取或另存 OAuth 凭证，也不改变模型、推理等级或限流配置。

## 安装 / Install

```sh
pi install npm:pi-llm-speed
```

也可以从 GitHub 安装：`pi install git:github.com/WangTingYeYe/pi-llm-speed@v0.1.0`。两种方式选一种即可。之前手动安装过的用户，应先移除 `~/.pi/agent/extensions/llm-speed.ts`，避免命令重复注册。启动 Pi，或在已打开的 Pi 内执行 `/reload`。

需要支持 `before_provider_request` 的 Pi（已在 Pi 1.7.0 验证）。开发时可在仓库根目录运行 `pi -e ./index.ts`。

## 使用

| 命令 | 效果 |
| --- | --- |
| `/fast` | 当前会话请求 Fast（`service_tier: "priority"`），底栏显示 `⚡ Fast` |
| `/ultrafast` | 当前会话请求 Ultrafast（`service_tier: "ultrafast"`），底栏显示 `⚡⚡ Ultrafast` |
| `/fast project`、`/ultrafast global` | 修改项目或全局默认值；两条命令都接受 `session`、`project`、`global` |
| `/speed` | 查看当前档位及三个作用域的设置 |
| `/speed standard [scope]` | 在指定作用域显式请求标准档；省略作用域时为 `session` |
| `/speed inherit [scope]` | 清除该作用域的覆盖，继续按优先级取值 |

**优先级：会话 > 项目 > 全局 > Pi/Codex 默认。** 设置项目或全局默认不会覆盖当前会话已有的设置；可用 `/speed inherit` 清除会话覆盖。后续请求生效，不会中断进行中的请求。

- 会话：写入 Pi 会话记录，恢复会话时读回；`/new` 不继承，`/tree` 随分支恢复。Pi 至少记录一条对话消息后才落盘；`--no-session` 不落盘。
- 项目：当前工作目录的 `.pi/llm-speed.json`，仅当该项目受 Pi 信任时读取或写入。
- 全局：`~/.pi/agent/llm-speed.json`（如果设置了 `--agent-dir`，则使用该目录）。

项目和全局配置也可手改，例如 `{"mode":"fast"}`；允许 `standard`、`fast`、`ultrafast`。删除相应文件即继承。同一 Pi 进程在下一轮对话前重新读取默认值。

插件优先读取本机 Codex CLI 目录 `${CODEX_HOME:-~/.codex}/models_cache.json` 中对应模型的档位；没有可用条目时使用已知的 Codex 订阅模型清单，其中只对 `gpt-6.2-sol` 启用 Ultrafast。切到不支持所选档位的模型时，不修改请求、不亮灯，也不偷偷降到另一个加速档位；切回支持的模型时恢复。闪电表示**所请求的档位**，并非服务端承诺；加速档可能更快消耗订阅额度。

## 验证

```bash
npm test            # 离线检查命令、作用域和状态栏
npm run test:live   # 用当前 Pi 的 Codex OAuth 再发 3 次小请求
```

在 `openai-codex/gpt-6.2-sol` 实测，出站请求分别是 `default`、`priority`、`ultrafast`，三档都正常回复；测试还确认了会话重开后恢复档位。三档完成事件均回报 `default`，该字段在 ChatGPT OAuth 路径上不能可靠确认实际服务档位（参见 [Codex 维护者说明](https://github.com/openai/codex/issues/14204#issuecomment-4033184620)）。

同一模型、同一 `low` 推理等级、同一固定输出（打印 100 到 299）各跑两次：**首个可见文本到末尾**的平均时间约为 Standard **12.10 秒**、Fast **8.20 秒**、Ultrafast **1.71 秒**。这是小样本的流式输出速度，不代表首字延迟、总耗时或服务端计费档位。
