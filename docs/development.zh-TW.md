# 開發 httpdog-house

[English](development.md) | 繁體中文 · 回到 [README](../README.zh-TW.md)

## 在本機試跑

需要 [Bun](https://bun.sh)。這裡的步驟都不會碰到 Cloudflare。

```bash
bun install
make dev-init                    # 本機的 secret 與本機資料庫
make admin-local NAME=you        # 會問你密碼
make dev                         # 介面在 http://localhost:3000,接收端在 http://localhost:8788
```

登入後打開 **keys**(金鑰)頁面,建立一把登記了 instance `web-01` 的金鑰,複製它的 secret。然後送點東西進來:

```bash
# 一則已簽章的測試告警
make test-alert SECRET=<那組 secret> INSTANCE=web-01

# 或者由 httpdog 本身送 3 則真的,在 httpdog 的工作目錄裡執行
HTTPDOG_WEBHOOK_URL=http://127.0.0.1:8788/alerts HTTPDOG_WEBHOOK_SECRET=<那組 secret> \
  httpdog --stdin --config rules.example.yaml < sample.log
```

幾秒內告警頁面就會出現它們,不用重新整理。用錯的 secret 送一則,它會出現在 **rejected**(被拒絕)頁面,並附上原因。

`make` 會列出所有指令。`make preview` 會 build 介面並用 wrangler 執行,也就是 Cloudflare 實際執行它的方式。

## 檔案位置

| 路徑 | 內容 |
|---|---|
| `ingest/src/receiver.ts` | 整個接收端:驗證、儲存、記錄拒絕、按 Email 通知的門鈴、每日清理 |
| `ingest/wrangler.jsonc` | 接收端的 Worker:資料庫、設定、每日排程 |
| `wrangler.jsonc` | 介面的 Worker,裡面是範例值。`nuxt build` 會把它合併到 `.output/server/wrangler.json` |
| `server/api/` | 介面的 API。`auth/` 是登入,`admin/` 需要 admin |
| `server/middleware/` | `01.door.ts`:門。`guard.ts`:誰可以呼叫什麼 |
| `server/notify/`、`server/plugins/notify.ts` | Email 通知:有哪些新告警、是不是該寄了(`digest.ts`)、信件的純文字與 HTML(`message.ts`),以及執行它們的 plugin。`server/notify/` 不用自動匯入,所以測試可以直接載入 |
| `server/plugins/page-headers.ts` | 頁面的 Content-Security-Policy |
| `server/utils/` | Session、密碼、輸入檢查 |
| `shared/` | 兩個 Worker 共用的程式:`crypto.ts`、`instances.ts`、`api.ts` 裡的型別。`door.ts` 放在這裡是因為腳本也會用到 |
| `app/pages/`、`app/components/` | 一個頁面一個檔案,以及它們共用的元件 |
| `app/content/en.ts`、`zh-tw.ts` | 介面上所有的文字,一種語言一個檔案,結構相同 |
| `app/assets/css/main.css` | 兩種主題的顏色、字型與共用的 class |
| `migrations/` | 資料庫結構 |
| `scripts/` | `setup.ts`(第一次部署)、`deploy-config.ts`(產生部署用的設定檔)、`create-admin.ts`、`send-test-alert.ts` |
| `deploy.env.example` | 每一套部署不一樣的值。複製出來的 `deploy.<名字>.env` 不會進版本控制 |
| `test/` | 單元測試,以及測外部輸入的 `fuzz.test.ts`。`d1.ts` 用記憶體內的 SQLite 加上真的資料表結構來代替 D1 |
| `.github/` | Workflow:`check.yml`、`fuzz.yml`、`codeql.yml`、`scorecard.yml`,以及替 release 附上簽章過的原始碼壓縮檔的 `release.yml`。`dependabot.yml` 每週提議新版本 |
| `osv-scanner.toml` | 對 `bun.lock` 回報、但其實不適用的公告,每一筆都寫了原因,以及過了哪一天就會再被回報 |

## 給修改這個專案的人

**部署與設定檔**

- **有進版本控制的設定檔裡不放真的值。** 真實部署的資料庫 id、網址或網域一律放在那套部署的檔案,不要寫進 `wrangler.jsonc`。要新增這類的值時,在 `deploy.env.example` 加一行,並由 `scripts/deploy-config.ts` 填進設定檔。
- **檔案也在門後面**,否則 `make deploy-ui` 會拒絕上傳。這需要兩件事:
  - `wrangler.jsonc` 裡的 `run_worker_first`,否則 Cloudflare 會自己把檔案交出去
  - 檔案的綁定不能叫 `ASSETS`。Nitro 的 Worker 進入點只要看到這個名稱,就會在任何 middleware 之前把檔案交給來要的人,而且不管 `wrangler.jsonc` 怎麼寫,Nitro 都會把這個名稱寫進自己的設定檔。所以 `bun run build` 會把它改名為 `FILES`(`scripts/deploy-config.ts built`)

  更新 Nuxt 或 Nitro 之後,請用 `make preview` 確認沒有 cookie 時拿不到檔案。
- **wrangler 一律帶 `-c`。** build 之後,不帶 `-c` 的 wrangler 會使用 Nitro 產生的設定檔:對部署介面是對的,對其他事情都是錯的。
- **更新 wrangler。** `scripts/setup.ts` 倚賴下面這些行為,是在 4.163.0 的原始碼裡確認的;測試用的是替身,不會測到。升級前請重新確認:
  - `d1 list --json` 會印出含 `uuid` 與 `name` 的清單
  - `d1 create --update-config=false` 不會去改 `wrangler.jsonc`
  - `whoami --json` 會印出登入的是誰和他的帳號,沒有人登入時會失敗
  - `queues info <名稱>` 在帳號有這個 queue 時成功,沒有時會說 `Queue "<名稱>" does not exist`
- **要與 httpdog 保持一致。** 請求內容、標頭與簽章是 httpdog 的對外介面(`docs/webhook.md`、`src/notify.rs`)。`test/shared.test.ts` 用 httpdog 自己的測試向量檢查簽章。

**介面**

- **請求自己的網址。** 在 Workers 上,h3 的 `getRequestURL()` 會把 HTTPS 請求說成 `http://`。請用 `server/utils/http.ts` 的 `requestOrigin()`。
- **顏色都是變數。** 每個顏色都來自 `main.css` 最上面,兩種主題各有一個值,不要在元件裡直接寫色碼。`nuxt.config.ts` 裡有一小段 inline script 會在畫面繪製前先設定好主題。
- **字型與語言。** Ubuntu Mono,只載入 Latin 子集,由這個網站自己提供;中文會退回系統字型。介面預設是英文,切換後會記在瀏覽器裡。

**Repository**

- **改動走 pull request**,`check`、`fuzz` 與 CodeQL 都通過才合併。pull request 上的 CodeQL 才是 OpenSSF Scorecard 認定的靜態分析;直接推到 `main` 的 commit 不會被計入。
- **Workflow** 的 action 一律釘在 commit SHA,只要求用得到的權限,也沒有 Cloudflare 的憑證,所以都不會部署。`release.yml` 在 release 發布之後上傳檔案,所以 repo 的 immutable releases 設定要保持關閉。
- **兩種語言。** README 與 `docs/` 裡的每一份文件都有 `.zh-TW.md` 的版本,`en.ts` 也有對應的 `zh-tw.ts`。改其中一份就要改另一份。
- **README 是寫給想把它跑起來的人**:它是什麼、`make setup`、接上主機。解釋原理或延伸用法的內容放在 `docs/`。

## 驗證過的範圍

**測試**

- **`make check`**:型別檢查與測試。單元測試涵蓋簽章(httpdog 自己的測試向量)、加密、密碼、樣式比對、門、用真的資料表結構測接收端與 Email 通知、重建告警資料表的 migration(在先前 migration 留下的資料上執行)、產生出來的設定檔,以及 `make setup` 的每一步(對象是只存在於測試裡的帳號)。
- **Fuzzing**:`test/fuzz.test.ts` 裡的性質,在 `make check` 中每個用 200 組輸入去試,在 `make fuzz` 中是 20,000 組。範圍包括接收端(沒有簽章的請求不會被存下來、不會得到錯誤回應)、簽章、加密、instance 樣式、頁面上的文字、信件的純文字與 HTML,以及部署的檔案。最初幾次執行找到三個問題,都已修正。
- **在 GitHub 上**,每次 push 都執行:`check.yml`、`fuzz.yml`(每個性質 5,000 組輸入)、`codeql.yml`(沒有回報過任何問題)與 `scorecard.yml`。

**在一台機器上**(macOS、wrangler 4.163.0,兩個 Worker 都跑在 wrangler 的本機執行環境裡)

- **httpdog 本身**:真的執行檔重播 `sample.log`,3 則已簽章的告警都送達;改用錯的 secret 時,9 次嘗試全部被拒絕並留下紀錄。
- **用 headless Chrome 測介面**,HTTP 與 HTTPS 都跑過:登入、新告警即時出現、篩選、金鑰的建立、編輯、停用與刪除、viewer 被擋在管理頁面與管理 API 之外、變更密碼,以及兩種語言、兩種主題在桌機與手機寬度下的頁面。
- **門與接收端的路徑**:回應和下面在 Cloudflare 上看到的相同,另外還確認了偽造的 cookie 會被擋下、檔案帶著快取標頭且條件式請求得到 `304`,以及沒有簽章的 `POST` 得到 `401`。
- **`make setup` 從頭跑到尾**,在 pseudo-terminal 裡用假的 wrangler 與假的 make:第一次執行、第二次執行(發現一切都已就緒),以及沒有終端機可以詢問的情況。
- **`wrangler deploy --dry-run`** 接受了從虛構檔案產生的設定檔,其中一份是第二套部署。

**在 Cloudflare 上**(一個帳號,Workers Paid 方案)

- **`make setup` 從頭跑到尾**,而且這套部署正在使用中:登入、各個頁面、httpdog 送來的已簽章告警有送達,被拒絕的請求也連同原因出現在 **rejected** 頁面。
- **從外面看門**:沒有 cookie 時,`/`、`/login`、API、檔案和錯的入口路徑得到的都是完全相同的 `404 not found`。入口網址回的是導向 `/login` 的重新導向,以及一個 `HttpOnly`、`Secure` 的 cookie;帶著它之後,一切都會回應。
- **從外面看接收端**:`/`、`/alerts`、`/health` 和錯的路徑都回 `404 not found`;在它的位址上,`/health` 回 `200`。
- **`/robots.txt` 是例外**:這個網域有 Cloudflare 自己提供的 robots.txt,兩個主機名稱都會回那一份。見[登入網址](deploying.zh-TW.md#登入網址)。
- **Email 通知**:送到正式接收端的測試告警有寄成一封信送達,在 Gmail 裡顯示的是 HTML 排版。
- **重建告警資料表的 migration**(`0003_alert_ids.sql`),對象是一套因為告警被刪除而不再寄信的部署:`make deploy` 把它套用到 D1 資料庫。之後資料表以 `AUTOINCREMENT` 編號,計數不低於最新一則告警,之後送來的告警也寄成信送達了。
- **沒有驗證**:免費方案、登入的速率限制、每日清理、第二套部署、被 Email Service 拒絕的信,以及 Gmail 以外的郵件程式裡的信。
