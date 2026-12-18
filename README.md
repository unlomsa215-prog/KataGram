# KataGram сервер

## Запуск на Render

1. Создайте аккаунт на github.com и новый репозиторий (можно приватный).
   Загрузите в него все файлы этой папки: server.js, package.json, .gitignore, папку public с admin.html.
   Кнопка «Add file» → «Upload files».

2. Создайте аккаунт на render.com и нажмите «New +» → «Web Service».
   Подключите GitHub и выберите репозиторий.

3. Заполните поля:
   - Runtime: Node
   - Build Command: npm install
   - Start Command: npm start
   - Instance type: для базы нужен платный план (Starter). На бесплатном плане
     данные стираются при каждом перезапуске.

4. В разделе Environment добавьте переменные:
   - NODE_VERSION = 22
   - ADMIN_PHONE = 8888888888   (это ваш номер +888 88 88 888 без знаков)
   - ADMIN_PASSWORD = придумайте длинный пароль (только здесь, не в файлах)
   - DB_PATH = /var/data/katagram.db

5. В разделе Disks добавьте диск (Add Disk):
   - Mount Path: /var/data
   - Size: 1 GB
   Диски доступны только на платных планах.

6. Нажмите «Create Web Service» и дождитесь «Live».

7. Откройте https://ваше-имя.onrender.com/admin.html и войдите
   номером +888 88 88 888 и своим ADMIN_PASSWORD.

Пароль, который был написан в чате, лучше сменить: поменяйте ADMIN_PASSWORD в Render
и сделайте «Manual Deploy». Админ обновит пароль при каждом запуске.

Бесплатный план засыпает без активности, первый запуск после паузы занимает до минуты.

## Локальный запуск (для проверки)

    npm install
    ADMIN_PHONE=8888888888 ADMIN_PASSWORD=длинный_пароль node server.js

Откройте http://localhost:3000/admin.html
