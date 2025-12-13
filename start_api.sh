#!/bin/bash
# Start the Zuli API server

# Activate virtual environment if it exists
if [ -d "venv" ]; then
    source venv/bin/activate
fi

# Start the API server
uvicorn api:app --reload --host 0.0.0.0 --port 8000

