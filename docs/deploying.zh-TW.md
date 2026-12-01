# 部署 httpdog-house

[English](deploying.md) | 繁體中文 · 回到 [README](../README.zh-TW.md)

兩個 Worker 加一個 D1 資料庫,都在你的 Cloudflare 帳號裡。所有東西都在你的機器上 build,再用 wrangler 上傳;Cloudflare 不負責 build,也不會讀取 Git repository。

- **請使用 Workers Paid 方案。** 它是在這個方案上部署並使用的。請避免使用免費方案:登入需要的 CPU 時間可能超過它給單一請求的上限(見[限制](#值得知道的-cloudflare-限制)),而且沒有在免費方案上測試過。
- **每個指令都要指定是哪一套部署**,例如 `make deploy DEPLOY=first`。`first` 是第一套部署,它的檔案是 `deploy.first.env`。沒有 `DEPLOY` 時,指令什麼都不做就停下來,並列出 checkout 裡有哪些部署。下面的內文為了簡短只寫 `make deploy`。

## 第一次之前:兩個主機名稱

```bash
cp deploy.env.example deploy.first.env
```

```
UI_DOMAIN=alerts.example.com       # 登入用
INGEST_DOMAIN=hook.example.com     # httpdog 送告警的地方
```

- **兩個不同的名稱,都在同一個 Cloudflare 帳號的某個網域底下,而且還沒有 DNS 紀錄。** 上傳 Worker 時 Cloudflare 會建立 DNS 紀錄與憑證。新的主機名稱可能要一兩分鐘才會有回應。
- **一套部署只會掛在這兩個名稱上。** 沒有它們就什麼都不會建立,`workers.dev` 的網址也一律關閉。
- **主機名稱不是祕密。** 憑證會登錄在公開的紀錄裡,掃描器會去拜訪在那裡找到的名稱。請取看不出用途的名稱。
- **之後要換的話**,改那一行再執行 `make deploy`。主機要跟著換成新的網址,送到舊網址的告警會遺失。

## 第一次:`make setup`

```bash
make setup DEPLOY=first
```

| 步驟 | 做了什麼 |
|---|---|
| 1. 帳號 | 需要的話先登入 Cloudflare。顯示帳號、兩個 Worker 與資料庫,然後詢問你:回答的不是 yes 就停下來 |
| 2. 資料庫 | 建立 `httpdog-house`,帳號裡已經有同名的就直接使用,並把 id 記進檔案 |
| 3. 資料表 | 套用 `migrations/`;wrangler 會先問你 |
| 4. Email | [Email 通知](#email-通知)打開時,建立它的 queue |
| 5. 接收端 | 把 ingest Worker 上傳到 `INGEST_DOMAIN` |
| 6. 介面 | build 並把 UI Worker 上傳到 `UI_DOMAIN` |
| 7. 金鑰 | 在兩個 Worker 上設定新的 `SECRETS_KEY`。它用來加密儲存的簽章 secret,不會存在其他地方 |
| 8. 第一個管理員 | 問你使用者名稱與密碼;已經有管理員就略過 |

- **沒有檔案或沒有兩個主機名稱,它會停在步驟 1 之前**:檔案不存在時先替你建立,並說明要填什麼。
- **可以重複執行。** 每一步只做還缺的部分,所以失敗之後會從停下來的地方接著做。
- **登入的身分可以使用多個帳號時,必須指定其中一個**:`CLOUDFLARE_ACCOUNT_ID=<id> make setup DEPLOY=first`。
- **最後會印出下面這兩個網址。** `make entry` 可以再顯示一次。

## 登入網址

```
https://<UI_DOMAIN>/<ENTRY_PATH>
```

對沒見過的瀏覽器,介面只有這一個網址會有回應。其他的一切(只打主機名稱、`/login`、API、每一個檔案)都回同樣的 `not found`。

- **每個瀏覽器打開一次就夠了。** 它會留下一個效期 400 天的 cookie,並把瀏覽器帶到登入頁。新增使用者時,把這個網址和帳號一起交給對方。
- **`ENTRY_PATH`** 是 `make setup` 產生的 16 個隨機字元,或是你事先填在檔案裡的名稱:8 到 64 個字母、數字、連字號或底線。
- **要更換的話**,設定另一個再執行 `make deploy-ui`。每個瀏覽器都要再打開新的網址一次;不會有人被登出。
- **它不是密碼。** 它讓陌生人和掃描器看不到這裡有什麼;保護告警的是登入。有人離開時就換掉。
- **`/robots.txt` 可能是例外。** 網域(zone)有 Cloudflare 自己提供的 robots.txt 時,兩個主機名稱都會由 Cloudflare 回應那一份。這是網域的設定,內容看不出這裡跑的是什麼。

## 接收端的網址

```
https://<INGEST_DOMAIN>/<INGEST_PATH>/alerts
```

這就是要填進主機 `HTTPDOG_WEBHOOK_URL` 的網址,keys 頁面會顯示。接收端的其他網址都回 `not found`,而且不讀取請求。所以陌生人送不了任何東西給它,**rejected** 頁面列出來的都來自你自己的主機。讓告警進得來的仍然是簽章。

- **`INGEST_PATH`** 由 `make setup` 產生或由你自己設定,規則和 `ENTRY_PATH` 相同。
- **已經有主機在送之後就不要動它。** 換掉它就要改每一台主機,這段期間送到舊網址的告警會遺失。真的要換的話:設定新的、執行 `make deploy`,然後馬上更新主機。

在本機上(`make dev`、`make preview`)沒有這道門,也沒有這個路徑。

## 之後每一次:`make deploy`

```bash
git pull && make deploy DEPLOY=first
```

它會跑檢查、更新資料表,再上傳兩個 Worker。`make deploy-ingest` 與 `make deploy-ui` 則各上傳一個。

## 你自己的設定:`deploy.first.env`

| 值 | 意義 |
|---|---|
| `UI_DOMAIN`、`INGEST_DOMAIN` | **必填。** 兩個主機名稱 |
| `DATABASE_ID` | 資料庫的 id。由 `make setup` 填入 |
| `ENTRY_PATH`、`INGEST_PATH` | 上面那兩個網址。由 `make setup` 填入,除非你自己設定 |
| `RETENTION_DAYS` | 告警保留幾天。預設 `365`;`0` 代表永久保留 |
| `MAX_SKEW_SECS` | 請求的時間戳可以相差幾秒,超過就拒絕。預設 `300` |
| `NOTIFY_FROM`、`NOTIFY_TO` | [Email 通知](#email-通知)。兩個都空著就是關閉 |

- **改了 `RETENTION_DAYS` 或 `MAX_SKEW_SECS` 之後**,執行 `make deploy-ingest`。保留天數改短,會在下一次每日清理時刪掉已經超過的告警。填的不是整數,部署會停下來。
- **Git 會忽略這個檔案。** 兩個 `wrangler.jsonc` 進版本控制,裡面只有範例值;部署指令會把你的值填進產生出來的設定檔,那些檔案 Git 也會忽略。所以公開的 fork 不會帶著任何人的部署。`SECRETS_KEY` 是 Cloudflare 的 secret,不會出現在檔案裡。

## 同一個帳號放多套部署

一套部署就是一個檔案 `deploy.<名字>.env`。名字會加在它在帳號裡每個東西的名稱後面;`first` 用的是不帶後綴的名稱。

| `DEPLOY=` | 檔案 | Worker | 資料庫 |
|---|---|---|---|
| `first` | `deploy.first.env` | `httpdog-house-ui`、`httpdog-house-ingest` | `httpdog-house` |
| `team-a` | `deploy.team-a.env` | `httpdog-house-ui-team-a`、`httpdog-house-ingest-team-a` | `httpdog-house-team-a` |

```bash
make setup  DEPLOY=team-a    # 第一次會寫出這個檔案:填好它的兩個主機名稱,再跑一次
make deploy DEPLOY=team-a    # 之後更新時使用
```

- **名字**是 1 到 32 個 a-z、0-9 與減號。不要改:換了名字就是另一套部署,會有新的 Worker 與新的資料庫。
- **每個檔案都從範例開始寫**(`make setup` 就是這樣做的),不要複製另一套部署的檔案。checkout 裡有兩個檔案的 `DATABASE_ID` 相同,或用了同一個主機名稱時,指令會停下來。
- **各套之間不共用任何東西。** 主機名稱、`SECRETS_KEY`、帳號、金鑰、告警、登入的 rate limiter 與 Email 通知的 queue,都是各自一份。

一次更新好幾套:

```bash
git pull && for name in first team-a; do make deploy DEPLOY=$name || break; done
```

## Email 通知

預設關閉。打開之後,告警進來幾秒內就會寄出一封信;之後不管進來多少則,最多一分鐘一封:

```
Subject: [httpdog-house] 37 new alerts: web-01, web-02

37 new alerts arrived between 2026-11-30 03:40:12 and 2026-11-30 03:44:58 UTC.

  31  web-01  env-probe
   4  web-01  login-bruteforce
   2  web-02  overload

The newest: https://alerts.example.com/alerts/18342
All alerts: https://alerts.example.com/
```

上面是純文字的版本。郵件程式顯示的是同樣內容的 HTML 排版:總數、instance 與規則的表格,以及開啟最新一則告警的按鈕。信裡有數量、名稱、時間和連結:絕不會有請求的內容,也沒有登入網址的路徑。原因見[如何運作](how-it-works.zh-TW.md#email-通知)。

寄信的是 Cloudflare 的 Email Service,它的寄信功能目前是 beta。先在 Cloudflare 後台的 **Compute > Email Service** 做兩件事:

1. **Email Sending:把寄件地址的網域 onboard 進來。** 它會在 `cf-bounce.<網域>` 底下加紀錄,不影響這個網域原本收的信。**請先檢查 DMARC**,用 `dig +short TXT _dmarc.<網域>`:網域沒有 DMARC 紀錄時,onboard 會加上一筆 `p=reject`,其他服務用這個網域名義寄出的信之後可能被拒收。
2. **Email Routing > Destination Addresses:加入收件地址**,再從 Cloudflare 寄到那裡的信完成驗證。

然後把兩個地址寫進這套部署的檔案,部署並測試:

```
NOTIFY_FROM=alerts@example.com
NOTIFY_TO=you@example.com
```

```bash
make deploy DEPLOY=first
make notify-test DEPLOY=first SECRET=<某把金鑰的 secret> INSTANCE=<那把金鑰列出的名稱>
```

- **`make notify-test` 會送一則簽過章的告警走完整條路**,幾秒內你應該會收到信。沒收到的話,`make tail-ui` 會顯示原因,例如 `E_SENDER_NOT_VERIFIED`(網域還沒 onboard)或 `E_RECIPIENT_NOT_ALLOWED`(地址還沒驗證)。
- **要關掉時**,把兩個值清空,再執行 `make deploy`。queue 會留在帳號裡,放著不花錢;`bunx wrangler queues delete httpdog-house-notify` 可以刪掉它(其他套部署的後面要加 `-<名字>`)。
- **在付費方案上,實際上不會多花錢。** 寄給已驗證地址的信免費。接收端每個執行中的副本最多每 5 秒送一則 queue 訊息,每月內含 100 萬次 queue 操作;每分鐘一次的排程一個月大約 43,000 次,每次都很短。

## 一步一步來

`make` 會列出所有指令。`make setup` 與 `make deploy` 會執行下面這些;它們也可以單獨使用,一樣要帶 `DEPLOY`。

| 指令 | 作用 |
|---|---|
| `make db-create` | 建立資料庫;印出的 id 要由你填進檔案 |
| `make db-migrate` | 建立或更新資料表 |
| `make notify-queue` | Email 通知打開而帳號裡沒有它的 queue 時,建立一個 |
| `make secrets` | 在兩個 Worker 上設定新的 `SECRETS_KEY`。已經設定過就會拒絕:換新的金鑰會讓已儲存的簽章 secret 無法解密 |
| `make admin NAME=you` | 建立管理員,或替帳號設定新密碼 |
| `make tail-ingest`、`make tail-ui` | 即時看某個 Worker 的 log |
| `make login`、`make whoami`、`make dry-run` | 不用 `DEPLOY`:登入、顯示帳號、打包兩個 Worker 但不上傳 |

## 值得知道的 Cloudflare 限制

實際數字請以 Cloudflare 官方頁面為準;這裡說明的是設計上倚賴哪些限制。

- **寫入列數。** 依 D1 的算法,一則告警大約是 7 列,之後刪除它又是差不多的量。在免費方案上,每天的寫入額度會是告警量大時最先碰到的限制。
- **讀取列數。** 列表與計數都是一次讀一頁。搜尋有上限:一次請求最多檢查 50,000 則告警。
- **CPU 時間。** 驗證密碼是刻意做得慢的。免費方案每個請求只有 10 ms 的 CPU 時間,登入需要的比這個多。如果登入失敗並出現錯誤 1102,原因就是這個,解法是付費方案。
- **Email Service。** Cloudflare 沒有公開每日上限;新帳號會從較低的上限開始,之後逐步提高。一分鐘一封的話,一套部署一天最多寄 1,440 封。
- 兩個 Worker 共用一個資料庫,所以也共用它的額度。
