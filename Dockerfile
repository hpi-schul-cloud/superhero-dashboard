FROM docker.io/node:24-alpine

ENV TZ=Europe/Berlin
EXPOSE 3033

RUN apk add --no-cache \
    autoconf \
    automake \
    build-base \
    make \
    nasm \
    python3

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts && npm cache clean --force

COPY bin /app/bin
COPY controllers /app/controllers
COPY helpers /app/helpers
COPY static /app/static
COPY views /app/views
COPY api.js /app/api.js
COPY app.js /app/app.js
COPY gulpfile.js /app/gulpfile.js

RUN npm run build

# set after "npm ci" and the build, because they need the devDependencies
ENV NODE_ENV=production

CMD ["npm", "run", "start"]
