FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /srv

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
RUN chmod -R a+rX /srv/app

RUN useradd --system --uid 10001 cephassist \
 && mkdir -p /data && chown cephassist /data && chmod 700 /data
VOLUME /data
USER cephassist

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/info')"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080"]
