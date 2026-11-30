# Built-in Agent Skills Attribution & Third-Party Notices

ApexCluster ships 14 built-in agent skills in `src/chat/skills/` following the open [Agent Skills](https://agentskills.io) `SKILL.md` format. Two skills are native to ApexCluster (`document-delivery` and `source-research`), and twelve skills are adapted from open-source GitHub repositories distributed under permissive **MIT** or **Apache-2.0** licenses.

## Attribution Table

| Built-in Skill | Upstream Repository | Upstream Path | Copyright / Maintainers | Upstream License |
| :--- | :--- | :--- | :--- | :--- |
| `document-delivery` | [Johnson-Durui/ApexCluster](https://github.com/Johnson-Durui/ApexCluster) | `src/chat/skills/document-delivery` | ApexCluster Contributors | MIT |
| `source-research` | [Johnson-Durui/ApexCluster](https://github.com/Johnson-Durui/ApexCluster) | `src/chat/skills/source-research` | ApexCluster Contributors | MIT |
| `frontend-design` | [anthropics/skills](https://github.com/anthropics/skills) | `skills/frontend-design` | Anthropic, PBC | Apache-2.0 |
| `canvas-design` | [anthropics/skills](https://github.com/anthropics/skills) | `skills/canvas-design` | Anthropic, PBC | Apache-2.0 |
| `ui-ux-pro-max` | [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | repository root | nextlevelbuilder Contributors | MIT |
| `ppt-master` | [hugohe3/ppt-master](https://github.com/hugohe3/ppt-master) (and reference patterns from [anthropics/skills](https://github.com/anthropics/skills) `skills/pptx`) | repository root / `skills/pptx` | Hugo He; Anthropic, PBC | MIT / Apache-2.0 |
| `frontend-slides` | [zarazhangrui/frontend-slides](https://github.com/zarazhangrui/frontend-slides) | repository root | zarazhangrui Contributors | MIT |
| `scientific-writing` | [K-Dense-AI/scientific-agent-skills](https://github.com/K-Dense-AI/scientific-agent-skills) | `skills/scientific-writing` | K-Dense AI Contributors | MIT |
| `literature-review` | [K-Dense-AI/scientific-agent-skills](https://github.com/K-Dense-AI/scientific-agent-skills) | `skills/literature-review` | K-Dense AI Contributors | MIT |
| `peer-review` | [K-Dense-AI/scientific-agent-skills](https://github.com/K-Dense-AI/scientific-agent-skills) | `skills/peer-review` | K-Dense AI Contributors | MIT |
| `venue-templates` | [K-Dense-AI/scientific-agent-skills](https://github.com/K-Dense-AI/scientific-agent-skills) | `skills/venue-templates` | K-Dense AI Contributors | MIT |
| `statistical-analysis` | [K-Dense-AI/scientific-agent-skills](https://github.com/K-Dense-AI/scientific-agent-skills) | `skills/statistical-analysis` | K-Dense AI Contributors | MIT |
| `workflow-planning` | [obra/superpowers](https://github.com/obra/superpowers) | `skills/brainstorming`, `skills/writing-plans` | Jesse Vincent (obra) and Contributors | MIT |
| `systematic-debugging` | [obra/superpowers](https://github.com/obra/superpowers) | `skills/systematic-debugging`, `skills/requesting-code-review`, `skills/verification-before-completion` | Jesse Vincent (obra) and Contributors | MIT |

## Modification Notice (Apache-2.0 Section 4 & MIT Compliance)

All third-party skills listed above have been adapted for ApexCluster's security boundary and `ExtensionHost` runtime:

1. Each `SKILL.md` was condensed and rewritten into self-contained workflow instructions with YAML frontmatter conforming to ApexCluster's strict `ExtensionHost` validator (`name` matching `^[a-z0-9][a-z0-9_-]{0,63}$`, single-line `description <= 500` characters).
2. External executable helper scripts and host-specific CLI assumptions were removed so skills operate safely inside ApexCluster's read-only skill contract (where `scripts/` directories are never exposed or executed via `skill_read`).
3. Tool guidance was aligned with ApexCluster's built-in toolset (`document_create`, `document_read`, `document_convert`, `web_search`, `mcp_call`, `image_generate`, and cross-vendor multi-agent verification).

## License Summaries

### MIT License

Applicable to skills adapted from `Johnson-Durui/ApexCluster`, `nextlevelbuilder/ui-ux-pro-max-skill`, `hugohe3/ppt-master`, `zarazhangrui/frontend-slides`, `K-Dense-AI/scientific-agent-skills`, and `obra/superpowers`:

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

### Apache License, Version 2.0

Applicable to skills adapted from `anthropics/skills` (`frontend-design`, `canvas-design`, and `pptx` reference patterns):

> Licensed under the Apache License, Version 2.0 (the "License"); you may not use these files except in compliance with the License. You may obtain a copy of the License at <https://www.apache.org/licenses/LICENSE-2.0>.
>
> Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.
