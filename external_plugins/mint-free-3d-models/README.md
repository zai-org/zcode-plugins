# Mint Free 3D Models

[中文](README_CN.md)

Find free 3D models for a game, a scene or a web page. The plugin searches more than 700 CC0 models by Poly Haven, Kenney, Quaternius and the Smithsonian Institution, all made or scanned by people. The `free-3d-models` skill helps the agent choose models in one style, download them and place them at real size in three.js, React Three Fiber, Babylon.js, Unity, Unreal, Godot or Blender.

## Get started

1. Install and enable Mint Free 3D Models in ZCode, then start a new session. There is nothing to sign in to.
2. Ask for what the project needs, for example:
   - "Find low-poly pine trees, a barn and a tractor for my three.js farm scene."
   - "Replace the boxes in my game with real CC0 models in one style."
   - "Find a realistic leather sofa as GLB and place it at its real size."

The agent uses two read-only tools of the `mint-free-models` server:

- `search_free_3d_models` finds models by one or two plain English words. It returns the maker, style, size in meters, triangle count, license, a preview picture and a download link.
- `show_free_3d_model` returns one model's size, source page and file link. Clients that display MCP Apps also show it in an interactive 3D viewer.

The library has no exact match for every word. The answer says whether a model has the name you asked for or is only similar.

## Access and data

- Needs internet access and a ZCode model that can call tools. No account, API key or payment is needed.
- The remote HTTP MCP server at `https://mcp.mint.gg/mcp/library` receives the search words and model names. Preview pictures and GLB files come from `mint.gg`. A copy of 272 low-poly models is on GitHub at [mintdotgg/free-low-poly-models](https://github.com/mintdotgg/free-low-poly-models).
- The plugin has no hooks, scripts or local server. When you ask for models, the agent downloads the GLB files you use into your project.
- Nearly all models are static. Only a few have animations.

## License

The skill and the configuration are under the MIT License. The models are [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/): commercial use is allowed and no credit is required. [Mint](https://mint.gg) runs the hosted server, which is not open source and is not included here. See Mint's [privacy policy](https://docs.mint.gg/privacy) and [terms](https://docs.mint.gg/terms-of-service).

Mint also makes 3D models from text or pictures with paid Credits. That is a separate service and is not part of this plugin.
