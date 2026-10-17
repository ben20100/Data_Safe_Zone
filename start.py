"""Honor hosting platform PORT; default to loopback outside a container."""
import os
import uvicorn

if __name__ == '__main__':
    uvicorn.run('asgi:app', host=os.environ.get('DASHBOARD_HOST', '127.0.0.1'),
                port=int(os.environ.get('PORT', '8765')), workers=1)
