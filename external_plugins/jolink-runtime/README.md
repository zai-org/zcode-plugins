# joLink for ZCode

Rerun selected JUnit tests after a Java edit. joLink keeps an Eclipse JDT workspace for incremental compilation in supported Maven and Gradle projects. It also supports application startup, breakpoints, variable inspection and compatible HotSwap changes. [中文说明](README_CN.md)

This community plugin is in alpha. Plugin version `0.1.0-alpha.1` uses the exact [joLink runtime 0.1.0a15](https://pypi.org/project/jolink-runtime/0.1.0a15/) release, also a pre-release. Check changes with your normal build and CI before release.

## Try it in a trusted local project

1. Install [uv](https://docs.astral.sh/uv/getting-started/installation/) and make sure ZCode can find `uvx` on PATH. Install the JDK required by your project. Confirm its Maven or Gradle build and the selected test work locally.
2. Install and enable **joLink** from the marketplace. Open a new ZCode Agent session in the project. If you already configured joLink manually, avoid running two registrations in the same workspace.
3. Ask the agent to check the connection and run a test.

> Call joLink's java_status once. Find one existing JUnit test class in this project. Run it with java_run_tests and report the class name, test result and elapsed time. Do not modify the source files.

The client may prefix tool names. For `java_run_tests`, supply the absolute module path as `project_path` and a list of fully qualified class names or `Class#method` selectors as `tests`. For a pending operation follow the returned `next_action` and check `java_status`. Check the final `passed` field even if `ok` is true.

If tools do not appear, check plugin status, PATH and access to package sources. Reconnect and start a new session. A first build prepares the workspace. Build scripts, generated sources and test dependencies can affect compatibility. See [usage](https://github.com/L1ch404/joLink-runtime/blob/main/docs/usage.md) and [report a problem](https://github.com/L1ch404/joLink-runtime/issues) with sensitive details removed.

## Execution, network and storage

- This plugin registers the full local stdio server via `uvx --from jolink-runtime==0.1.0a15 jolink-runtime`. It installs no hooks, custom prompts or UI. It requires no joLink account, paid API or additional model. ZCode's configured model still handles agent messages and tool outputs.
- On first use, uv may fetch Python, packages and dependencies. joLink can prepare missing JDT, Temurin JRE and related assets in the background. This configuration selects official download sources. Project builds may fetch dependencies. Tests and applications can perform their own network and file operations.
- Tool calls can read project files, run build scripts, tests and applications, inspect local JVMs and variables, change running code and stop processes. Build tools and joLink write local caches, build outputs, diagnostic logs and state. Logs and debugger output can contain sensitive data. Use only trusted development projects. Keep debugging ports local and avoid production systems.
- Stop applications and active tests before disabling the plugin. Disabling it does not clear external caches or project outputs.

## Sources and licenses

The plugin contains configuration and documentation. [joLink source](https://github.com/L1ch404/joLink-runtime) is MIT-licensed for its own code. See [third-party notices](https://github.com/L1ch404/joLink-runtime/blob/main/THIRD_PARTY_NOTICES.md) for Eclipse components (EPL-2.0), Temurin (GPLv2 with the Classpath Exception) and other components. [uv](https://github.com/astral-sh/uv) is available under MIT or Apache-2.0. No third-party binaries are bundled here.
