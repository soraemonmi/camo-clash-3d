# CAMO CLASH 3D

最大20人で遊ぶ、ブラウザ向け3Dペイントかくれんぼゲームです。

## Renderへのデプロイ

このリポジトリは `.payload/` 内の分割Base64アーカイブをビルド時に復元し、Node.jsサーバーを起動します。

- Build: `cat .payload/part-*.b64 | base64 -d > /tmp/camo-clash.zip && unzip -oq /tmp/camo-clash.zip && npm --prefix camo-clash install`
- Start: `npm --prefix camo-clash start`
- Health check: `/health`

## ローカル起動

1. リポジトリをクローンします。
2. 上記のBuildコマンドでアーカイブを復元します。
3. `cd camo-clash && npm install && npm start`
4. `http://localhost:3000` を開きます。

## 注意

ゲームルームはサーバーメモリ上に保持されます。サーバー再起動時にはルームが消えます。初版のため、公開後に実機・複数端末で追加テストしてください。
