FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip python3-venv bash curl ca-certificates git && rm -rf /var/lib/apt/lists/*
USER node
WORKDIR /work
ENV HOME=/tmp PYTHONUSERBASE=/work/.python PATH=/work/.python/bin:$PATH
CMD ["bash"]
