# 极简模式（minimal）的持久 shell：为什么修不回来

> 版本：0.5.9 · 记录于 2026-12-10 · 对应锚点 A-334

## 现象

内置的极简模式（`minimal`）在选中后会显示「加载失败」（broken），卡点是
`persistent-pwsh (@deepseek-ai/dsh-tool-pwsh-persistent): waiting for terminals`。
用户提出的目标是「修好 broken，**同时保留持久 shell**」。broken 已修（0.5.8），
但**持久 shell 无法在本机恢复**——本文记录为什么，以及替代方案。

## 证据

### 1. PTY 提供者在 Loader 层从未激活

```
cordis_inspect_query(host / Config / listConfigs {name:"@deepseek-ai/dsh-terminal"})
→ entries: [ { id: "include:optional-terminal-registry", status: "inactive" } ]
```

三种不同的 patch 状态下（原生 minimal、覆盖 minimal、注入 terminal 组）都是同一条、
同一个 `inactive`。同一时刻 `optional-terminal-panel` 一直
`pending (waiting for service: terminals)` —— 两处症状同源：**terminals 服务不存在**。

### 2. 原生 minimal 的 PTY 行根本不进 Config 列表

删掉覆盖恢复原生 minimal 后重新挂载：

- `@deepseek-ai/dsh-terminal` 仍只有 1 条 entry（bundle 的 registry），`pty` 行**不出现**；
- `optional-terminal-panel` 仍 `pending (waiting for service: terminals)`；
- 极简模式内的 `terminal-bash` / `terminal-pwsh` / `persistent-bash` / `persistent-pwsh`
  全部依赖 `isolate: { terminals: true }` 组内的 PTY 提供者，宿主看不到它。

### 3. 自己注入 terminal 组也救不回来

往 `~/.dsh/profiles/desktop/cordis.patch.yml` 追加 `cordis:group`
（`registry + terminal-bash + terminal-pwsh + tool-terminal`），两次重载后：

- 三个行**终于有 entry**（说明 insert 生效）；
- 但 `registry` / `terminal-bash` / `terminal-pwsh` **仍全为 `inactive`**；
- 去掉 `!!js` 的 `disabled` 表达式改静态配置，**结论不变**。

## 为什么不是本插件能修的

三条路径方向不同（删 `isolate`、改 `persistent-pwsh` 的 config、注入组），全部失败。
按本工作区规则第十五条（错误分类）与第二十条（否定能力前至少试 3 个样本），
这已经超出「参数不对」的范畴，属于**宿主管线缺陷**：

- profile 里的 `@deepseek-ai/dsh-terminal` 是 `0.2.1-alpha.2`，宿主是 `0.2.2-rc.5`；
- 该包的 `Service` 在 isolate 作用域内注册 `terminals`，但 entry 恒 `inactive`，
  说明它从未被实例化；
- `Config` 列表只暴露组外一条 registry，组内行对宿主不可见是 isolate 的正常表现，
  真正的断点是**组内 provider 未激活**。

插件层能做的只有两件事：**覆盖 minimal 把 broken 换成可用的纯 pwsh 工具**（0.5.8），
以及**把这个结论记下来并给出替代**（本文）。

## 替代：不依赖 PTY 的持久进程

`ultra_sh` 的 `background: true` 提供跨调用的后台作业：

```
ultra_sh { action: "run",  command: "long-build.sh", background: true }   → jobId
ultra_sh { action: "logs", jobId, offset: 0 }                             → 增量输出
ultra_sh { action: "wait", jobId }                                        → 等待结束
ultra_sh { action: "kill", jobId }                                        → 终止整棵进程树
```

覆盖「长时间跑、分次读输出、随时终止」三个用途，且不依赖 `@deepseek-ai/dsh-terminal`。

## 回滚

覆盖 `preset-minimal` 的注释里保留了回滚命令；备份在
`work/tmp/cordis.patch.yml.bak*`（本项目）与
`~/.dsh/profiles/desktop/cordis.patch.yml.bak*`（profile），
其中 `.bak6` 是 0.5.8 状态（含覆盖、无 terminal 组）。

恢复原生（会重新 broken）：

```bash
# 删掉 profile patch 里 "- id: preset-minimal" 这一段即可
```

## 如果上游将来修好了

判据：`cordis_inspect_query`（Config / `@deepseek-ai/dsh-terminal`）出现**至少 2 条 entry
且其中一条 `active`**，或 `agentPresets.inspectCompositions(ctx)` 返回非空。届时删掉
`preset-minimal` 覆盖即可让原生持久 shell 回来，本文随之作废。
