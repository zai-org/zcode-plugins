---
name: free-3d-models
description: Find free CC0 3D models (GLB) that people made or scanned, check how they look, download them and put them into a scene at their real size. Use when the user asks for free 3D models or game assets (免费 3D 模型、3D 素材、游戏素材), for example low-poly trees, furniture, vehicles, characters, animals, buildings, food, props or museum scans, when a three.js, React Three Fiber, Babylon.js, Unity, Unreal, Godot or Blender project needs objects, or when a scene is still made of boxes and spheres. It finds existing models and does not generate new ones.
---

# Free 3D models

The MCP server of this plugin, `mint-free-models`, searches more than 700 models by Poly Haven, Kenney, Quaternius and the Smithsonian Institution. They are CC0: free for commercial work, with no credit required. None of them is AI-generated. No account is needed.

If the server cannot be reached, 272 of the low-poly models are also on GitHub: `https://raw.githubusercontent.com/mintdotgg/free-low-poly-models/main/models.json` lists them, `glb/<slug>.glb` is the file and `thumbs/<slug>.jpg` its picture.

## Find

1. Write down every object the scene needs, the most visible ones first. Usually 5 to 12 are enough. Repeat them in other sizes and rotations instead of loading more.
2. Call `search_free_3d_models` once for each, with one or two plain English words: "pine tree", "leather sofa", "race car". Translate the user's word first if it is in another language. Several searches can run in parallel.
3. **Read `match`.** `named`: the first `namedTotal` models have that name, the rest are only similar. `related`: none has it, and all are only similar. `none`: nothing fits. In the last two cases try another common word (sofa for couch, truck for lorry) before you take one.
4. **Choose one style for the whole scene** and pass it as `style`: `low-poly` (Kenney, Quaternius) or `realistic` (Poly Haven, Smithsonian). Mixed styles look like a mistake.
5. Look before you decide, because a name can promise more than the model. Open `previewImageUrl`, or call `show_free_3d_model`, which shows the model in 3D where the client can display MCP Apps.

| What the library is good at | What it does not have |
| --- | --- |
| Low-poly: vehicles with separate wheels, farm, medieval village, castle, pirates, graveyard, arcade, trains, space, food, trees, animals, characters | Ordinary houses, roads, parcels, benches, mailboxes, coins, clouds, floating islands and platforms: build these in code. Characters that move their limbs: nearly all models are static |
| Realistic: furniture, lamps, tools, kitchen, garden, street, camping gear, plants, rocks | Modern houses, whole rooms, streets, people of today |
| Scans: skeletons, fossils, statues, old instruments, clothes | Brands, and characters from films or games |

## Use

- Download the file at `glbUrl` into the project and load it from there. Do not link to it from a published page: the project should not depend on somebody else's server.
- Keep a list with `file`, `slug`, `name`, `madeBy`, `license` and the maker's page (`sourceUrl` in the answer of `show_free_3d_model`).
- **Set the size.** `dimensionsMeters` is the file's own size (x, y, z). Many files are scaled to 1.9 m on their longest side, a cookie as well as a barn. The factor is the real size divided by the file's size.
- **Set it on the floor.** The origin is often in the middle. Raise the model by the lowest point of its bounding box.
- Watch `triangles` and `glbBytes` when you repeat a model or build for phones. Use instancing for more than about five copies.

three.js:

```js
const { scene: model } = await new GLTFLoader().loadAsync("models/barn.glb");
model.scale.setScalar(7 / new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3()).y); // 7 m high
model.position.y -= new THREE.Box3().setFromObject(model).min.y;
model.traverse(node => { if (node.isMesh) node.castShadow = node.receiveShadow = true; });
```

Elsewhere:

- **React Three Fiber:** `const { scene } = useGLTF("/models/barn.glb")`, then `<Clone object={scene} scale={...} />` from drei for several copies.
- **Babylon.js:** `await BABYLON.ImportMeshAsync("models/barn.glb", scene)` with `@babylonjs/loaders`. It adds a root node that flips the z axis, so scale that one.
- **Unity and Unreal cannot read WebP textures inside a GLB.** All realistic files and a third of the low-poly ones have them. Take low-poly models from the GitHub copy, which has PNG. Convert a realistic one: `npx @gltf-transform/cli@4 png in.glb out.glb --formats "*"`.
- **Unity:** add the package `com.unity.cloud.gltfast`, then drop the file into Assets. Forward becomes +z.
- **Godot 4:** drop the file into the project, right-click it, "New Inherited Scene". Set "Root Scale" in the import tab.
- **Unreal 5:** drag the file into the Content Browser (Interchange). Meters become centimeters by themselves.
- **Blender:** File, Import, glTF 2.0. After setting the size: Object, Apply, Scale.

## Tell the user

Say which models you took, who made them, with a link to the maker's page (`sourceUrl`), and what you did not find. Never call a `related` model by the name of the thing they asked for.
