# Create an AI episode and first storyboard

```bash
mangaflow workspace use ws_public_id
mangaflow project use project_id
mangaflow episode create-cost --script-file ./episode-01.txt
```

Show the returned asset-analysis points and obtain explicit confirmation. Only then run the following with the exact reviewed value:

```bash
mangaflow episode create --name "第一集" --mode ai --script-file ./episode-01.txt --confirm-cost <confirmed-points>
mangaflow episode use chapter_id_from_previous_output
mangaflow episode show
```

Keep IDs from JSON output. Wait for asset analysis and verify the episode's extracted assets and voice matching. Complete all character, scene and prop images before separately quoting and confirming `episode confirm-assets`; only then wait for the storyboard task and list storyboards. Creating an AI episode starts asset analysis and does not skip these gates.
