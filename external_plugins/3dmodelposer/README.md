# 3D Model Poser (ZCode Plugin)

Find a drawing reference by describing the pose you need. **3D Model Poser** searches a curated library of 136 single-figure, couple, two-person, and hand poses, shows multi-angle WebP references with drawing tips (when available), and builds timed gesture drawing lists. Every pose links to the free browser 3D editor at [https://3dmodelposer.com](https://3dmodelposer.com). No account is required.

## Tools

- `search_poses` — Search poses by keywords, type, category, mood, difficulty, or relationship (`en` / `ja`).
- `get_pose_reference` — Show multi-angle WebP reference images, drawing tip (omitted for hands), and 3D editor link.
- `create_practice_session` — Build a non-repeating timed gesture drawing list (`warmup`, `ladder`, `hands_warmup`).

## Example Prompts

- Find a sword fight pose for two rivals
- Show me a back hug from several angles
- Plan a 5-minute gesture drawing warm-up

## Endpoint, Privacy & Attribution

- MCP endpoint: `https://3dmodelposer.com/api/mcp/zcode` (stateless Streamable HTTP, read-only, no login).
- Privacy: Search terms and options are used only to return matching pose references and are never stored, used for training, or tied to an account ([https://3dmodelposer.com/privacy](https://3dmodelposer.com/privacy)).
- Hand model attribution: Hand model adapted from "Female Hand" by yanix, CC BY 4.0 ([https://3dmodelposer.com/about](https://3dmodelposer.com/about)).
- Documentation: `https://github.com/daniquispe4567/3dmodelposer-plugins`
- Support: [https://3dmodelposer.com/about#contact](https://3dmodelposer.com/about#contact) (`support@3dmodelposer.com`).
- License: MIT applies only to the plugin files in this directory; the website, 3D models, and pose images remain subject to their respective licenses ([https://3dmodelposer.com/terms](https://3dmodelposer.com/terms)).
