# 部署 httpdog-house

[English](deploying.md) | 繁體中文 · 回到 [README](../README.zh-TW.md)

它從一開始就是為 Cloudflare 設計的:兩個 Worker 加一個 D1 資料庫,都在你的帳號裡。所有東西都在你的機器上 build,再用 wrangler 上傳;Cloudflare 不負責 build,也不會讀取 Git repository。

**請使用 Workers Paid 方案。** 它是在這個方案上部署並使用的。請避免使用免費方案:登入需要的 CPU 時間可能超過它給單一請求的上限(見[限制](#值得知道的-cloudflare-限制)),而且沒有在免費方案上測試過。

**每個會連到 Cloudflare 的指令都要指定是哪一套部署**,例如 `make deploy DEPLOY=first`:`first` 是第一套部署,它的檔案是 `deploy.first.env`。不會替你選,所以指令不會動到你沒打算動的那套部署。沒有 `DEPLOY` 時,指令什麼都不做就停下來,並列出 checkout 裡有哪些部署。下面列出的指令都有帶;內文裡的 `make deploy` 等等,指的都是帶上它的指令。

## 第一次之前:兩個主機名稱

一套部署只會掛在你自己的兩個主機名稱上,不會出現在別的地方。沒有它們就什麼都不會建立:缺少時 `make setup` 和每一次部署都會停下來,而兩個 Worker 的 `workers.dev` 網址一律關閉。

```bash
cp deploy.env.example deploy.first.env
```

```
UI_DOMAIN=alerts.example.com       # 登入用
INGEST_DOMAIN=hook.example.com     # httpdog POST 的地方:https://hook.example.com/<一段路徑>/alerts
```

- **兩個都要是同一個 Cloudflare 帳號裡某個網域底下的名稱**,而且不能相同。
- **兩個都還沒有 DNS 紀錄。** 它們會各自成為所屬 Worker 的 Custom Domain:上傳 Worker 時 Cloudflare 會建立 DNS 紀錄與憑證,不需要手動加任何東西。新的主機名稱可能要一兩分鐘才會有回應。
- **主機名稱不是祕密。** 它的憑證會登錄在公開的紀錄裡,掃描器也會去拜訪它得知的每一個主機名稱。所以介面不會讓陌生人看到任何東西(見[登入網址](#登入網址)),接收端也只在一個沒有人猜得到的網址上收告警(見[接收端的網址](#接收端的網址))。取一個看不出用途的名稱,透露的就更少。
- **之後要換主機名稱**,改這兩行再執行 `make deploy` 就可以。主機上的 `HTTPDOG_WEBHOOK_URL` 要跟著換成新的網址,送到舊網址的告警會遺失。

在還沒有這個檔案的 checkout 裡執行 `make setup DEPLOY=first`,它會替你建立檔案,說明要填什麼,然後停下來。

## 第一次:`make setup`

| 步驟 | 做了什麼 |
|---|---|
| 開始之前 | 從這套部署的檔案讀兩個主機名稱(`DEPLOY=<名字>` 對應 `deploy.<名字>.env`)。缺任何一個就停在這裡:不會問任何問題,也不會建立任何東西。它會說明檔案裡要填什麼。檔案裡的 `ENTRY_PATH` 與 `INGEST_PATH` 可以現在自己取,也可以留空讓 `make setup` 產生 |
| 1. Cloudflare 帳號 | 這台機器還沒登入的話,`wrangler login` 會開啟瀏覽器。接著它會顯示登入的是誰、是哪個帳號,列出要建立或使用的兩個 Worker 與資料庫,以及它們的主機名稱,並詢問你。回答的不是 yes 就會停下來,什麼都不會建立。登入的身分可以使用多個帳號時,必須指定其中一個:`CLOUDFLARE_ACCOUNT_ID=<id> make setup DEPLOY=first`。回答 yes 之後,如果 `deploy.first.env` 還沒有 `ENTRY_PATH` 與 `INGEST_PATH`,它會各寫入一個新的 |
| 2. 資料庫 | 建立 D1 資料庫 `httpdog-house`,並把它的 id 記在 `deploy.first.env`。帳號裡已經有同名的資料庫時,就直接使用它。檔案裡已經有 `DATABASE_ID` 時,它必須就是這個資料庫:這在步驟 1 詢問之前就會確認 |
| 3. 資料表 | 套用 `migrations/`。wrangler 會先問你要不要繼續 |
| 4. Email 通知 | 檔案裡有 `NOTIFY_FROM` 與 `NOTIFY_TO` 時,帳號裡還沒有通知用的 queue 就建立一個(見 [Email 通知](#email-通知))。沒有的話,會說明通知是關閉的 |
| 5. 接收端 | 把 ingest Worker 上傳到 `INGEST_DOMAIN`。Cloudflare 會建立這個主機名稱的 DNS 紀錄與憑證 |
| 6. 介面 | build 並把 UI Worker 上傳到 `UI_DOMAIN`,做法相同 |
| 7. 金鑰 | 產生 `SECRETS_KEY` 並設定到兩個 Worker。它用來加密資料庫裡的簽章 secret,不會存在其他地方,也沒有人需要知道它的內容 |
| 8. 第一個管理員 | 問使用者名稱,再問兩次密碼。已經有管理員時會略過 |

重複執行是安全的。每一步都會先看現況,只做還缺的部分,所以失敗之後會從停下來的地方接著做;對已經完成的部署,它只會重新上傳兩個 Worker。

## 登入網址

`make setup` 最後會印出它,`make entry` 可以再顯示一次:

```
https://<UI_DOMAIN>/<ENTRY_PATH>
```

對沒見過的瀏覽器,介面只有這一個網址會有回應。其他的一切,包括只打主機名稱、`/login`、API 和每一個檔案,都只會回同樣的 `not found`:沒有登入頁可以被碰巧找到,沒有標題、沒有圖示,沒有任何東西說明這裡跑的是什麼。

- **打開這個網址一次就夠了。** 它會留下一個 cookie,並把瀏覽器帶到登入頁。之後這個瀏覽器直接用主機名稱就可以,效期 400 天,再打開一次這個網址會重新計算。
- **每個瀏覽器、每個人都要走一次。** 新增使用者時,把這個網址和帳號一起交給對方。
- **`ENTRY_PATH` 放在 `deploy.first.env`。** `make setup` 會產生 16 個隨機字元,除非檔案裡已經有你自己設定的(8 到 64 個字母、數字、連字號或底線)。沒有它,任何部署都不會進行。
- **要更換的話**,設定另一個再執行 `make deploy-ui`。在去過新的網址之前,每個瀏覽器都會再被擋在外面。這不會結束 session;瀏覽器通過之後,登入狀態和原本一樣。
- **它不是密碼。** 它讓陌生人和掃描器看不到這裡有什麼;保護告警的仍然是後面的登入。這個網址會留在瀏覽器的歷史紀錄和傳送它的管道裡,所以請當成只有自己人知道的東西,有人離開時就換掉。
- **`/robots.txt` 可能由 Cloudflare 回應。** 如果這個網域(zone)有 Cloudflare 自己提供的 robots.txt,Cloudflare 會用它取代 Worker 回的 `not found`,兩個主機名稱都一樣。內容是 Cloudflare 的制式文字,看不出這裡跑的是什麼。這是 Cloudflare 後台裡網域的設定,不是這個專案的設定。
- **在本機上沒有這道門**:`make dev` 與 `make preview` 在任何網址都會回應。

## 接收端的網址

```
https://<INGEST_DOMAIN>/<INGEST_PATH>/alerts
```

這就是要填進主機 `HTTPDOG_WEBHOOK_URL` 的網址,keys 頁面會把它和主機需要的其他設定一起顯示出來。接收端只在這個網址收告警:只打主機名稱、單純的 `/alerts` 和其他任何網址,都只會回 `not found`,而且不在這個網址上的請求不會被讀取、檢查或記錄。

- **陌生人送不了任何東西給它。** 不知道路徑就沒有請求可以拒絕,所以陌生人做的任何事都不會出現在 **rejected** 頁面上,也不會消耗資料庫的寫入。那裡列出來的都來自知道網址的人:secret 填錯、名稱沒有金鑰登記,或時鐘不準的自家主機。
- **讓告警進得來的仍然是簽章。** 路徑只決定誰有機會嘗試。
- **`INGEST_PATH` 放在 `deploy.first.env`**,由 `make setup` 產生或由你自己設定,規則和 `ENTRY_PATH` 相同。
- **已經有主機在送之後就不要動它。** 換掉它就等於要改每一台主機的 `HTTPDOG_WEBHOOK_URL`,而這段期間送到舊網址的告警會遺失:httpdog 重試 3 次就放棄。真的要換的話,設定新的、執行 `make deploy`,然後馬上更新主機。
- **在本機上沒有這個路徑**:`make dev` 在 `/alerts` 收告警。

## 之後每一次:`make deploy`

```bash
git pull && make deploy DEPLOY=first
```

`make deploy` 會跑檢查、更新資料表;[Email 通知](#email-通知)打開而帳號裡還沒有它的 queue 時建立一個;最後上傳兩個 Worker。`make deploy-ingest` 與 `make deploy-ui` 則各上傳一個。

## 你自己的設定:`deploy.first.env`

每一套部署不一樣的東西,都只放在這裡:

| 值 | 意義 |
|---|---|
| `UI_DOMAIN`、`INGEST_DOMAIN` | **必填,由你自己填。** 兩個主機名稱,見上方 |
| `DATABASE_ID` | D1 資料庫的 id。由 `make setup` 填入 |
| `ENTRY_PATH` | 登入網址的最後一段,見上方。由 `make setup` 填入,除非你自己設定了 |
| `INGEST_PATH` | 接收端網址裡 `/alerts` 前面的那一段,見上方。由 `make setup` 填入,除非你自己設定了 |
| `RETENTION_DAYS`、`MAX_SKEW_SECS` | 接收端的設定,見下方 |
| `NOTIFY_FROM`、`NOTIFY_TO` | [Email 通知](#email-通知):兩個都留空就是關閉 |

Git 會忽略這個檔案。兩個 `wrangler.jsonc` 有進版本控制,裡面一直是範例值;部署指令會把你的值寫進產生出來的設定檔(`wrangler.deploy.json`、`ingest/wrangler.deploy.json` 與 `.output/server/wrangler.json`),這些檔案 Git 也會忽略。如果有人把真的 id、網址或 route 寫進有進版本控制的設定檔,`make check-config` 會擋下部署。所以公開的 fork 不帶任何人的部署資料,你也可以從同一份 checkout 部署與 push。Secret 從來不在會進版本控制的檔案裡:`SECRETS_KEY` 是 Cloudflare secret,在本機則放在 `.dev.vars`。

## 同一個帳號放多套部署

一套部署就是一個檔案 `deploy.<名字>.env`,`<名字>` 就是這套部署的名字。`first` 是第一套,用不帶後綴的名稱。其他的由你取名,名字會加在它在帳號裡每個東西的名稱後面:

| `DEPLOY=` | 檔案 | Worker | 資料庫 |
|---|---|---|---|
| `first` | `deploy.first.env` | `httpdog-house-ui`、`httpdog-house-ingest` | `httpdog-house` |
| `team-a` | `deploy.team-a.env` | `httpdog-house-ui-team-a`、`httpdog-house-ingest-team-a` | `httpdog-house-team-a` |

所以資料庫是靠你取的名字區分的。名字是 1 到 32 個 a-z、0-9 與減號。

```bash
make setup  DEPLOY=team-a    # 第一次會寫出這個檔案:填好它自己的兩個主機名稱,再跑一次
make deploy DEPLOY=team-a    # 之後更新時使用
```

- **每個指令都要指定是哪一套**,第一套也一樣:沒有 `DEPLOY` 時指令會停下來,並列出 checkout 裡的部署。`make setup` 在請你回答 yes 之前,會列出要建立或使用的兩個 Worker 與資料庫;其他會連到 Cloudflare 的指令,也都會先印出讀的是哪個檔案、要動的是哪兩個 Worker。
- **不要改名字。** 換了名字就是另一套部署,會有新的 Worker 與新的資料庫。
- **從範例開始寫這個檔案**(`make setup` 就是這樣做的),不要複製另一套部署的檔案:那個檔案裡的 `DATABASE_ID` 是那一套的資料庫。checkout 裡有另一個檔案的 `DATABASE_ID` 相同,或用了同一個主機名稱時,這套部署的指令都會停下來;檔案裡的 `DATABASE_ID` 不是檔名對應的資料庫時,`make setup` 也會停下來。
- **各套之間不共用任何東西**:主機名稱、`SECRETS_KEY`、登入的 rate limiter、帳號、金鑰與告警都是各自一份;打開 Email 通知時,queue 也是各自一個(`httpdog-house-notify-team-a`)。Git 會忽略所有 `deploy.*.env`。

把 checkout 裡的每一套部署都更新到最新:

```bash
git pull && for name in first team-a; do make deploy DEPLOY=$name || break; done
```

## 接收端的設定

這是 `deploy.first.env` 裡另外兩個值。留空就使用預設值。

| 值 | 預設值 | 意義 |
|---|---|---|
| `RETENTION_DAYS` | `365` | 告警保留幾天。超過的每天刪除一次。`0` 代表永久保留 |
| `MAX_SKEW_SECS` | `300` | 請求的時間戳可以與接收端時鐘相差多少秒。超出範圍的請求會被拒絕 |

```
RETENTION_DAYS=30
```

```bash
make deploy-ingest DEPLOY=first
```

改短之後,下一次每日清理就會生效,把已經太舊的告警刪掉。每一套部署有自己的設定。填的不是整數時部署會停下來,這樣打錯字就不會被當成預設值。

## Email 通知

預設關閉。打開之後,告警進來幾秒內就會寄出一封信;之後不管進來多少則,最多一分鐘一封。信裡寫的是哪個 instance、哪條規則來了幾則告警、在什麼時間,並附上連結:

```
Subject: [httpdog-house] 37 new alerts: web-01, web-02

37 new alerts arrived between 2026-11-30 03:40:12 and 2026-11-30 03:44:58 UTC.

  31  web-01  env-probe
   4  web-01  login-bruteforce
   2  web-02  overload

The newest: https://alerts.example.com/alerts/18342
All alerts: https://alerts.example.com/
```

信裡絕不會有請求的內容(message、group、log 那一行)。那些是陌生人寫的字,而從你自己網域寄出的信會被收件人相信。信裡也沒有登入網址的路徑:沒去過登入網址的瀏覽器點這些連結,一樣只會看到 "not found"。

寄信的是 Cloudflare 的 Email Service,寄信功能目前是 beta。要先在 Cloudflare dashboard 的 **Compute > Email Service** 做兩件事:

1. **在 Email Sending 底下 onboard 寄件地址的網域**,這個網域要在同一個 Cloudflare 帳號裡。Cloudflare 會在 `cf-bounce.<網域>` 底下加紀錄(MX、SPF、DKIM),不會動網域本身的 MX,所以這個網域現在收的信不受影響。**先查 DMARC:** 網域還沒有 DMARC 紀錄時,onboard 會加一筆 `p=reject`,之後其他服務用這個網域寄、但沒通過 SPF 或 DKIM 的信,會被拒收。`dig +short TXT _dmarc.<網域>` 有輸出,就表示已經有了。
2. **在 Email Routing > Destination Addresses 加入收件地址**,再從 Cloudflare 寄到那裡的信完成驗證。寄給已驗證的地址,每種方案都免費。

然後把兩個地址寫進這套部署的檔案並部署:

```
NOTIFY_FROM=alerts@example.com
NOTIFY_TO=you@example.com
```

```bash
make deploy DEPLOY=first
make notify-test DEPLOY=first SECRET=<某把金鑰的 secret> INSTANCE=<那把金鑰列出的名稱>
```

`make deploy` 第一次會建立這套部署的 queue,叫 `httpdog-house-notify`(其他套部署的後面會加上它的名字);`make setup` 也會建。`make notify-test` 會送一則簽過章的告警到接收端,接收端會像其他告警一樣儲存,幾秒內你應該會收到信。沒收到的話,`make tail-ui` 會顯示 Email Service 給的原因,例如 `E_SENDER_NOT_VERIFIED`(網域還沒 onboard)或 `E_RECIPIENT_NOT_ALLOWED`。沒寄出去的信,一分鐘後會連同這段時間新進來的告警再寄一次。

要關掉時,把兩個值清空,再跑 `make deploy`。queue 會留在帳號裡,放著不花錢;`bunx wrangler queues delete httpdog-house-notify` 可以刪掉它。

在付費方案上,除了你原本就付的費用之外,實際上不會多花錢。寄給已驗證地址的信免費,也不算在額度內。接收端每個執行中的副本最多每 5 秒送一則 queue 訊息,每則 3 次操作,每月內含 100 萬次操作。每分鐘一次的排程一個月大約 43,000 次,每次都很短,每月內含 1,000 萬次請求。

## 一步一步來

`make setup` 會替你執行這些指令;它們也可以單獨使用,一樣要帶 `DEPLOY`(`make login`、`make whoami` 與 `make dry-run` 不用)。`make` 會列出所有指令。

| 指令 | 作用 |
|---|---|
| `make login`、`make whoami` | 登入 Cloudflare;顯示目前登入的是哪個帳號 |
| `make db-create` | 建立資料庫;印出的 id 要由你填進 `deploy.first.env` |
| `make db-migrate` | 建立或更新資料表 |
| `make notify-queue` | Email 通知打開時,帳號裡沒有它的 queue 就建立一個 |
| `make secrets` | 給兩個 Worker 同一把新的 `SECRETS_KEY`。已經設定過就會拒絕,因為換新的金鑰會讓已儲存的簽章 secret 無法解密 |
| `make admin NAME=you` | 建立管理員,或替帳號設定新密碼 |
| `make dry-run` | 打包兩個 Worker 並檢查兩份設定,但不上傳 |
| `make tail-ingest`、`make tail-ui` | 即時看某個 Worker 的 log |
| `make notify-test SECRET=... INSTANCE=...` | 送一則簽過章的測試告警到已部署的接收端,一路走到寄出信件 |

## 值得知道的 Cloudflare 限制

實際數字請以 Cloudflare 官方頁面為準;這裡說明的是設計上倚賴哪些限制。

- **寫入列數。** 依 D1 的算法,一則告警大約是 7 列(本身、索引,以及兩張彙總表),之後刪除它又是差不多的量。所以免費方案每天的寫入額度,會是告警量大時最先碰到的限制。
- **讀取列數。** 列表與計數都是一次讀一頁。例外是搜尋,它有上限:一次請求最多檢查 50,000 則告警。
- **CPU 時間。** 驗證密碼是刻意做得慢的。在付費方案上登入正常。免費方案每個請求只有 10 ms 的 CPU 時間,登入需要的比這個多;Cloudflare 在免費方案上會不會放行還沒測過。如果登入失敗並出現錯誤 1102,原因就是這個,解法是付費方案。
- **Email Service** 負責寄通知,它的寄信功能目前是 beta。Cloudflare 沒有公開每日上限;新帳號會從較低的上限開始,之後逐步提高。最多一分鐘一封,最壞的情況一套部署一天寄 1,440 封。
- 兩個 Worker 共用一個資料庫,所以也共用它的額度。
