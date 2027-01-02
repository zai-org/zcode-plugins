# joLink for ZCode

改动 Java 文件后，可以用 joLink 重跑指定的 JUnit 测试。它在支持的 Maven 和 Gradle 项目中复用 Eclipse JDT 工作区做增量编译，也支持启动应用、打断点、查看变量和对兼容的改动执行热更新。[English](README.md)

这是社区插件的 Alpha 版本。插件版本为 `0.1.0-alpha.1`，固定使用预发行版 [joLink 运行时 0.1.0a15](https://pypi.org/project/jolink-runtime/0.1.0a15/)。发布前请用项目原有的构建流程和 CI 复核。

## 在可信的本地项目中试用

1. 安装 [uv](https://docs.astral.sh/uv/getting-started/installation/)，确保 ZCode 能从 PATH 找到 `uvx`。安装项目所需的 JDK，确认在本地用项目的 Maven 或 Gradle 命令可以构建并运行所选测试。
2. 在插件市场安装并启用 **joLink**。在项目中新建 ZCode Agent 会话。如果之前手动配置过 joLink，请避免在同一工作区重复注册。
3. 让 Agent 检查连接并运行测试。

> 请调用一次 joLink 的 java_status，找出项目里一个已有的 JUnit 测试类，用 java_run_tests 执行它，报告类名、测试结果和耗时。不要修改源码。

客户端可能会给工具名加前缀。调用 `java_run_tests` 时，将模块绝对路径传给 `project_path`，将测试类全限定名或带方法名的 `Class#method` 选择器放入 `tests` 数组。操作尚未完成时，请依照返回的 `next_action` 调用 `java_status`。即便 `ok` 为真，也要检查最终结果中的 `passed`。

如果看不到工具，请检查插件是否启用、PATH 是否正确、下载源能否访问，然后重新连接并新建会话。第一次构建需要准备工作区。构建脚本、生成代码和测试依赖可能影响兼容性。可查阅[使用指南](https://github.com/L1ch404/joLink-runtime/blob/main/docs/usage.md)，也可在脱敏后[提交问题](https://github.com/L1ch404/joLink-runtime/issues)。

## 执行权限、网络与存储

- 插件通过 `uvx --from jolink-runtime==0.1.0a15 jolink-runtime` 注册完整的本地 stdio 服务，不安装 Hook、自定义提示词或 UI。无需 joLink 账号、付费 API 或额外模型。Agent 消息与工具输出仍由 ZCode 配置的模型处理。
- 首次使用时，uv 可能下载 Python、软件包和依赖，joLink 可能在后台准备缺少的 JDT、Temurin JRE 等资源。本配置使用官方下载源。项目构建可能下载依赖，测试和应用自身也可能联网和读写文件。
- 工具调用可以读取项目文件，执行构建脚本、测试和应用，查看本机 JVM 和变量，更新运行中的代码并停止进程。构建工具和 joLink 会在本机写入缓存、构建输出、诊断日志及状态。日志和调试输出可能包含敏感信息。请仅用于可信的开发项目，限定调试端口在本机访问，避免连接生产环境。
- 停用前请先停止应用与尚在执行的测试。停用插件不会清理外部缓存或项目输出。

## 来源与许可证

插件只包含配置和说明文档。[joLink 源码](https://github.com/L1ch404/joLink-runtime)的自有代码采用 MIT 许可证。Eclipse 组件（EPL-2.0）、Temurin（GPLv2 附 Classpath Exception）等详见[第三方声明](https://github.com/L1ch404/joLink-runtime/blob/main/THIRD_PARTY_NOTICES.md)。[uv](https://github.com/astral-sh/uv) 采用 MIT 或 Apache-2.0 许可证。插件不捆绑第三方二进制文件。
