FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=8765 DASHBOARD_HOST=0.0.0.0
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
RUN useradd --create-home --uid 10001 dashboard
COPY engine.py asgi.py start.py ./
COPY dist ./dist
USER dashboard
EXPOSE 8765
CMD ["python", "start.py"]
