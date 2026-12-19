# health-vietnam

[中文文档](./README_CN.md)

Zero-auth remote Streamable HTTP MCP plugin for [Health Vietnam](https://healthvietnam.com) ([GitHub repository](https://github.com/healthvietnam/healthvietnam.com)), giving ZCode read-only access to bilingual medical guides, standardized ICD-10/WHO ATC/vaccine hubs, 41 clinical calculators & screeners (including 16 core WHO Asia-Pacific & international calculators), 84,000+ verified Vietnam medical facilities, and healthcare career/salary tools across 15 languages (8 live site editions + 7 gateway locales).

## What it provides

Declares the `health-vietnam` remote Streamable HTTP MCP server (`https://healthvietnam.com/mcp`, no API key or credentials required) exposing 12 read-only tools (`readOnlyHint: true`):

- **Medical guides & knowledge graph:** `search_medical_guides`, `get_medical_knowledge_graph`, `search_medical_hubs`, `list_health_topics`
- **Clinical calculators & screeners:** `recommend_clinical_tools`, `calculate_health_metric`, `get_clinical_methodology`, `get_health_quiz_methodology`
- **Vietnam medical directory & careers:** `search_medical_directory`, `search_healthcare_jobs`, `calculate_vn_salary_benefits`, `get_career_knowledge_graph`

## Network access & dependencies

- Connects only to `https://healthvietnam.com/mcp` via Streamable HTTP when invoking a tool.
- Requires no API key, account, credentials, local files, or shell commands.
- Medical content and calculator results are informational and do not replace professional medical advice or clinical diagnosis.

## License

Data, clinical content, and open documentation are licensed under [CC-BY-4.0](https://github.com/healthvietnam/healthvietnam.com) (`./LICENSE`).
