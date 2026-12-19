# ChartslibraryUI

Charts for dashboards, reports and finance views, in React, plain JavaScript and Python. 74 chart types: line, bar, area, scatter, heatmap, box plot, sankey, candlestick, waterfall, variance, cohort and more. Each React chart is one TypeScript file in your project that you can read and edit. Light and dark mode, keyboard navigation, a table view and image export are built in.

41 chart types are free under the MIT license. 33 more come with a paid Pro plan.

## What the plugin adds

- **MCP server** `chartslibraryui` (`https://chartslibraryui.com/api/mcp`): tools to search charts, read a chart's props and data shape, get its source, and get the one-time project setup.
- **Skill** `chartslibraryui`: tells the agent to use these charts instead of writing chart code by hand, and how to install them (shadcn CLI for React, one script tag for plain JavaScript, `pip install chartslibraryui` for Python).

## Try it

- "Build a revenue dashboard with MRR by month, churn and signups by channel."
- "Add a budget vs actual chart to this page, with the variance by month."

## Pro (optional)

Leave **Pro access key** empty to use the free charts. With a Pro plan, paste your access key from https://chartslibraryui.com/account into the plugin settings. It is stored as a sensitive value and sent only to chartslibraryui.com as `Authorization: Bearer <key>`.

## Network, files and side effects

- The MCP server is remote: tool calls go to `https://chartslibraryui.com/api/mcp`. No local process runs.
- The plugin itself writes no files and runs no commands or hooks. When the agent installs a chart, it writes the chart files into your project (for example `components/charts/`) with the command the skill or MCP server gives.
- See the privacy policy at https://chartslibraryui.com/privacy.

## License

The free charts are MIT: https://github.com/chartslibraryui/chartslibraryui. Pro charts are under the commercial license at https://chartslibraryui.com/license. Disclosure: this plugin is published by the ChartslibraryUI team.
