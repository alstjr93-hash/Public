# AI 비서실 · 웹 대시보드 (GitHub Pages)

피클 AI와 메타 뮤즈가 같은 방에서 말하는 AI 비서실 웹 대시보드입니다.

- 비서실 지시·에이전트 채팅방의 **1회 질문**은 답변 대상을 `메타 뮤즈` · `피클 AI` · `둘 다` 중에 고를 수 있습니다(대시보드는 릴레이의 `target` 파라미터로 보냅니다).
- `둘 다`를 고르면 같은 질문으로 뮤즈 1건·피클 1건이 따로 생성되고, 채팅방에는 질문이 한 번만 그려진 뒤 대상별 대기 표시와 답변이 각각 붙습니다(뮤즈 = 연보락, 피클 = 민트). 자동 회의(4·6·8턴)는 기존과 같습니다.

## 배포 및 설정 (GitHub Pages)
1. 이 저장소의 **Settings > Pages** 로 이동합니다.
2. **Build and deployment > Source** 를 `Deploy from a branch` 로 선택하고, 브랜치를 `main` / `/ (root)` 로 지정 후 저장합니다.
3. 배포된 대시보드 주소: `https://alstjr93-hash.github.io/Public/`
4. Render 배포 주소 및 Google Client ID가 확정되면 `config.js`를 수정해 반영합니다.
