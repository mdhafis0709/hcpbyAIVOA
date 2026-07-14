import os
import json
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import List, Dict, Any

from db import get_all_interactions, save_interaction
from agent import event_generator

app = FastAPI(title="Generative Form-Filling Dashboard API")

# Configure CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class ChatRequest(BaseModel):
    message: str
    history: List[Dict[str, Any]]
    form_state: Dict[str, Any]

@app.post("/api/chat")
async def chat_endpoint(request: ChatRequest):
    return StreamingResponse(
        event_generator(request.message, request.history, request.form_state),
        media_type="text/event-stream"
    )

@app.get("/api/interactions")
def get_interactions_endpoint():
    try:
        return {"interactions": get_all_interactions()}
    except Exception as e:
        return {"error": str(e), "interactions": []}

# New endpoint to save a submitted interaction
from pydantic import BaseModel

class InteractionPayload(BaseModel):
    hcp_name: str = ""
    interaction_type: str = ""
    date: str = ""
    time: str = ""
    attendees: list = []
    topics: list = []
    materials: list = []
    samples: list = []
    sentiment: str = ""
    outcomes: str = ""
    follow_up: str = ""
    submitted: bool = False

@app.post("/api/interactions")
def post_interaction(payload: InteractionPayload):
    try:
        saved = save_interaction(payload.dict())
        return {"success": True, "interaction": saved}
    except Exception as e:
        return {"success": False, "error": str(e)}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
