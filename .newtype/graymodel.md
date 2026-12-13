# 灰模一页纸 · newtype
> 目标：newtype 3 动词极简门面 ｜ 模式：existing_repo ｜ 2026-12-13T13:51:07.864Z

## 1. 模块分布（4 个标准腔体）
| 腔体 | LOD | 状态 | 现有文件 |
|---|---|---|---|
| entry | LOD 300 | DRIFT | tools/cli.mjs |
| core | LOD 300 | DRIFT | cage-app/ace_playbook.mjs、cage-app/active_view_loop.mjs、cage-app/admin_api.mjs、cage-app/agent_plane.mjs |
| data | LOD 300 | CONVERGED | data/ace_playbook.json、data/allowed_models.json、data/custom_rules.json、data/evolved_guards.json |
| tests | LOD 300 | DRIFT | tests/ablation_real_effect.test.mjs、tests/ab_loop.test.mjs、tests/ace_playbook.test.mjs、tests/active_view_humble_loop.test.mjs |

## 2. 白模对齐
距离 D=0.300（0=完全对齐）｜已对齐 1 / 偏离 3 / 空腔 0 / 孤儿 0
空腔：无｜偏离（含 TODO/FIXME）：entry、core、tests
孤儿文件（没人引用）：gates/l0_precommit.mjs、gates/l1_ci.mjs、gates/l2_release.mjs、tools/act_guard.mjs、tools/agent_portability.mjs

【首诊】newtype 共 226 个文件，扫到 182 个接口、24 个没人引用的孤儿文件。
多模态分拣：代码 406、文档/聊天 30、媒体资产 0、配置/数据 16；立体首诊结论 TRIANGULATED_CONFIRMED，隐性风险 2 条。
已有 190 个测试文件。
雷区标记：cage-app/compute_space_plan.mjs:478、cage-app/mess_to_clarity_engine.mjs:125，动手前先看。
已把 30 条核实过的事实写进世界模型，另有 0 个盲区待补（见 world_atlas.json 的觅食队列，共 0 项）。

## 3. 拓扑盲区
β1=0 个未填补环洞（环里没有测试面兜底）｜世界模型 sorry 盲区 0 个

## 4. 推荐验收命令
    npm test

## 5. 第一步该填哪块空腔
entry（DRIFT）：建一个入口文件（如 src/index.mjs），让人一条命令就能跑起来
