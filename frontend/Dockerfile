FROM nginxinc/nginx-unprivileged:stable

USER root

RUN apt-get update \
    && apt-get upgrade -y \
    && apt-get remove -y libxml2 nginx-module-njs nginx-module-xslt \
    && rm -rf /var/lib/apt/lists/*

USER 101

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html app.js styles.css /usr/share/nginx/html/

EXPOSE 8080