---
name: extractor
description: 影视创作独立技能 extractor
---

针对输入 target 单独抽取 character、scene 或 prop。读取已有资产清单，复用同名及括号别名角色；同一地点不同时间或光照状态分别记录。角色描述包含年龄感、体态、脸部特征、发型、服饰、配饰与可见气质；场景描述包含空间布局、出入口、材质、固定陈设和光源，不含人物；道具只选推动剧情且需保持外观的物品，最多三件，可为空。不要编造无关资产。输出 JSON 数组，每项 kind,name,description,time（仅场景）。
