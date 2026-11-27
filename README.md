# COOKIE FORGE

画像から **2ピース式クッキー型（CUTTER＋STAMP）** のSTLを生成するWebアプリ。
すべてブラウザ内で処理し、画像は外部に送信しません。GPUサーバー・有料API・ログイン不要。

公開URL: https://tetetepoke.github.io/cookie-forge/

## 使い方
1. **IMAGE** — PNG / JPEG / WebP / SVG を読み込む（またはサンプルを選ぶ）
2. **TRACE** — 外周（金）と模様（青緑）を確認。しきい値・背景許容差・ノイズ除去・スムージングを調整し、必要なら「模様＋/−」「外形＋/−」で手動修正
3. **DESIGN** — 寸法（mm）を調整
4. **PREVIEW** — 3D生成 → CUTTER / STAMP / 組み合わせ / 分解 / 完成クッキー を確認
5. **EXPORT** — `cutter.stl` / `stamp.stl` / ZIP一括

## 形状の仕組み
- CUTTER：外周輪郭の外側に壁。刃先（下端）→上部へ段階的に厚くなるテーパー、上部にフランジ。STLはフランジ面を下にした造形向き。
- STAMP：外周を片側クリアランス分だけ内側にオフセットした板＋凸模様＋裏面の持ち手。
  - 持ち手「台形」：45°の段々形状で、持ち手面を下にしてサポートなしで造形できる（推奨）
  - 持ち手「中央ノブ」：円柱ノブ（造形時はサポートが必要）
  - STLは持ち手面が下、模様が上の造形向き（=押したとき正しい向きになるよう反転済み）
- メッシュは入れ子のオフセット曲線だけで構成し、壁と水平面が同一頂点を共有するため、構造上 閉じた2-多様体になります。生成後に独立した検証（閉じ・非多様体・法線・自己交差・重複面・浮遊パーツ・底面平坦・実寸・干渉）を実行します。

## ファイル構成
```
index.html        UI（起動確認・エラー表示つき）
css/style.css
js/app.js         UI・Three.jsプレビュー・設定保存（ES module）
js/trace.js       画像解析（背景除去・二値化・輪郭・模様・線幅補正）
js/geometry.js    メッシュ生成と検証（Worker / メインスレッド / Node 共通）
js/worker.js      生成処理用 Web Worker
js/stl.js         バイナリSTL・ZIP書き出し
vendor/           three.js r170, OrbitControls, clipper-lib 6.4.2, earcut 2.2.4
samples/          内蔵サンプル（円形・星形・ハート・動物の顔・キャラクター・文字ロゴ）
```

## 食品接触について
一般的なフィラメントで造形しただけでは食品用途に安全とはいえません。アプリ内の注意事項を必ずお読みください。

## ライセンス表記
three.js (MIT), clipper-lib (Boost Software License), earcut (ISC)
