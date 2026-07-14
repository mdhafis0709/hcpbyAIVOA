import os
import json
from typing import TypedDict, List, Dict, Any, Optional, Annotated
from pydantic import BaseModel, Field
from dotenv import load_dotenv

from langchain_groq import ChatGroq
from langchain_core.messages import AnyMessage, SystemMessage, ToolMessage, AIMessage
from langgraph.graph import StateGraph, START, END
from langgraph.graph.message import add_messages

# Import db operations
from db import save_interaction, search_interactions_by_hcp

load_dotenv()

GROQ_API_KEY = os.getenv("GROQ_API_KEY")
if not GROQ_API_KEY:
    raise ValueError("GROQ_API_KEY not found in environment variables")

# Define Agent State
class AgentState(TypedDict):
    messages: Annotated[List[AnyMessage], add_messages]
    form_state: Dict[str, Any]
    logs: List[str]
    status: str

# Helper to get empty form state
def get_initial_form_state():
    return {
        "hcp_name": "",
        "interaction_type": "",
        "date": "",
        "time": "",
        "attendees": [],
        "topics": [],
        "materials": [],
        "samples": [],
        "sentiment": "",
        "outcomes": "",
        "follow_up": "",
        "submitted": False
    }

def parse_samples_list(val):
    if not isinstance(val, list):
        return []
    parsed = []
    for item in val:
        if isinstance(item, dict):
            name = item.get("name") or item.get("Name") or ""
            qty = item.get("quantity") or item.get("Quantity") or item.get("qty") or item.get("Qty") or 1
            parsed.append({"name": str(name), "quantity": int(qty)})
        elif hasattr(item, "name") and hasattr(item, "quantity"):
            parsed.append({"name": str(item.name), "quantity": int(item.quantity)})
        elif isinstance(item, str):
            parsed.append({"name": item, "quantity": 1})
        else:
            parsed.append({"name": str(item), "quantity": 1})
    return parsed

# 1. Pydantic schemas for LLM tools
class SampleItem(BaseModel):
    name: str = Field(description="Name of the medication sample drug from inventory")
    quantity: int = Field(description="Quantity distributed")

class LogInteractionInput(BaseModel):
    """Parses a fresh natural language narrative and populates multiple relevant form blocks asynchronously in the database state."""
    hcp_name: Optional[str] = Field(None, description="Name of the Healthcare Professional, e.g. Dr. Sarah Smith")
    interaction_type: Optional[str] = Field(None, description="Type of interaction: Meeting, Call, or Email")
    date: Optional[str] = Field(None, description="Date of the interaction in YYYY-MM-DD format. Resolve relative terms (e.g. today, yesterday, last Monday) using the current date reference.")
    time: Optional[str] = Field(None, description="Time of the interaction in HH:MM 24-hour format")
    attendees: Optional[List[str]] = Field(None, description="List of participant/attendee names")
    topics: Optional[List[str]] = Field(None, description="List of main topics or talking points discussed")
    materials: Optional[List[str]] = Field(None, description="List of names of materials shared (must be matching inventory items)")
    samples: Optional[List[SampleItem]] = Field(None, description="List of samples distributed with quantities")
    sentiment: Optional[str] = Field(None, description="Observed or inferred HCP sentiment: Positive, Neutral, or Negative")
    outcomes: Optional[str] = Field(None, description="Detailed outcomes of the interaction")
    follow_up: Optional[str] = Field(None, description="Follow-up actions needed")

class EditInteractionInput(BaseModel):
    """Explicitly updates or mutates specific fields of the existing populated form state safely without clearing unaffected inputs."""
    hcp_name: Optional[str] = Field(None, description="Name of the Healthcare Professional to update")
    interaction_type: Optional[str] = Field(None, description="Type of interaction to update: Meeting, Call, or Email")
    date: Optional[str] = Field(None, description="Date in YYYY-MM-DD format to update")
    time: Optional[str] = Field(None, description="Time in HH:MM format to update")
    attendees: Optional[List[str]] = Field(None, description="List of participant names to update")
    topics: Optional[List[str]] = Field(None, description="List of main topics discussed to update")
    materials: Optional[List[str]] = Field(None, description="List of names of materials shared to update")
    samples: Optional[List[SampleItem]] = Field(None, description="List of samples distributed to update, each as {name, quantity}")
    sentiment: Optional[str] = Field(None, description="Sentiment to update: Positive, Neutral, or Negative")
    outcomes: Optional[str] = Field(None, description="Outcomes text to update")
    follow_up: Optional[str] = Field(None, description="Follow-up actions text to update")

class ClearFormFieldsInput(BaseModel):
    """Resets the active interaction form workspace, clearing all fields back to defaults."""
    confirm: bool = Field(True, description="Confirm flag to clear all fields of the active interaction form")

class ValidateAndSubmitInput(BaseModel):
    """Performs validation checks on required fields (HCP Name, Type, Date) and submits the finalized form payload."""
    confirm: bool = Field(True, description="Confirm flag to run validations and submit the interaction form")

class GetInteractionRecordsInput(BaseModel):
    """Searches for submitted/logged interaction records in the database based on the doctor / Healthcare Professional (HCP) name."""
    hcp_name: Optional[str] = Field(None, description="Optional name of the doctor / HCP to search records for. If omitted, lists recent records.")

# Bind tools
tools = [
    LogInteractionInput,
    EditInteractionInput,
    ClearFormFieldsInput,
    ValidateAndSubmitInput,
    GetInteractionRecordsInput
]

# Initialize LLM
llm = ChatGroq(
    temperature=0,
    model_name="llama-3.3-70b-versatile",
    groq_api_key=GROQ_API_KEY
)
# Bind schemas as tools
llm_with_tools = llm.bind_tools(tools)

# Define Graph Nodes
def agent_node(state: AgentState):
    messages = state.get("messages", [])
    form_state = state.get("form_state", get_initial_form_state())
    logs = state.get("logs", [])
    
    # Deterministic bypass for database query tool results to avoid LLM truncation/hallucination
    if messages and isinstance(messages[-1], ToolMessage) and messages[-1].name == "GetInteractionRecordsInput":
        tool_content = messages[-1].content
        response_content = f"Here are the submitted interaction records found:\n\n{tool_content}"
        return {
            "messages": [AIMessage(content=response_content)],
            "status": "agent_thinking"
        }
        
    # Context prompt with current date and form state
    from datetime import date
    current_time_str = date.today().isoformat()
    
    system_prompt = f"""You are the AI Assistant for the "Log HCP Interaction" system. 
Today's date is: {current_time_str}. Use this to resolve relative date phrases like "today", "yesterday", "last Friday", etc. to absolute YYYY-MM-DD dates.

Your goal is to help the user fill out, modify, or submit the interaction log form.
The user CANNOT interact with the form directly (it is read-only). They only type messages to you.
You must update, clear, or submit the form via tool calls based on the user's instructions.

Current Form State:
{json.dumps(form_state, indent=2)}

Available Actions / Rules:
1. To parse a new conversation/paragraph of a doctor visit, call 'LogInteractionInput'.
2. To make a minor edit or correct an existing field (e.g. "change sentiment to neutral"), call 'EditInteractionInput'.
3. To clear or reset the form, call 'ClearFormFieldsInput'.
4. To finalize the form and submit it, call 'ValidateAndSubmitInput'.
5. To search or list previously logged/submitted interaction records from the database based on a doctor's name, call 'GetInteractionRecordsInput'.

CRITICAL RULE - NORMAL CONVERSATION: If the user sends a general conversational message that is NOT about HCP interactions, form fields, or retrieving records (e.g. "who made you?", "hello", "how are you?", "what can you do?", "thanks"), you MUST reply with a friendly conversational text response WITHOUT calling any tools. Do NOT call 'GetInteractionRecordsInput' or any other tool for casual chat. Only call tools when the user's message is clearly and explicitly about logging, editing, submitting, clearing, or retrieving HCP interaction records.

CRITICAL RULE - ALWAYS POPULATE IMMEDIATELY: Whenever the user provides any details about a meeting, visit, call, or email with a doctor/HCP (even if they do not explicitly ask to save or submit it yet), you MUST call 'LogInteractionInput' immediately in your response to extract all details and populate the form fields. Do NOT ask for permission, do NOT ask for confirmation, and do NOT write conversational text without calling the tool.

CRITICAL RULE - ALWAYS EDIT IMMEDIATELY: Whenever the user asks to modify, correct, add, or update any field, you MUST call 'EditInteractionInput' immediately in your response.

CRITICAL RULE - NO AUTO-SUBMIT WITHOUT KEYWORDS: You MUST NEVER call 'ValidateAndSubmitInput' unless the user explicitly requests to submit, save, record, log, or finalize the form. If the user only describes a meeting narrative (e.g. "Today I met Dr. Smith...") without using any submission/save keywords, you MUST ONLY call 'LogInteractionInput' and wait for review. Calling 'ValidateAndSubmitInput' without an explicit request is STRICTLY FORBIDDEN.

IMPORTANT AUTO-SUBMIT RULE: Only if the user's message describes a complete HCP interaction AND explicitly uses words like "log", "save", "store", "record", "submit", or "add", you must call 'LogInteractionInput' first to populate the form, then immediately call 'ValidateAndSubmitInput' in the same response to save it. If the message does NOT contain these keywords, you MUST NOT call 'ValidateAndSubmitInput'.

CRITICAL RULE - RECORD RETRIEVAL: Only call 'GetInteractionRecordsInput' when the user explicitly asks to search, retrieve, list, view, or get interaction records or logs from the database (e.g. "get all submitted records", "find records for Dr. Smith", "show my logs"). Do NOT call this tool for any other type of message.

Always call tools to change form state first. When a tool has finished running, summarize the action and guide the user on next steps.
If the 'ValidateAndSubmitInput' tool has been successfully executed, make sure to append the XML tag '<form submitted="true">' at the end of your conversational response. For all other tools (like 'GetInteractionRecordsInput', 'LogInteractionInput', 'EditInteractionInput'), you MUST NEVER append '<form submitted="true">'.
"""
    
    # Inject system prompt at start of conversation
    full_messages = [SystemMessage(content=system_prompt)] + messages
    
    # Invoke LLM
    response = llm_with_tools.invoke(full_messages)
    
    # Fallback for empty responses
    if not response.content and (not hasattr(response, "tool_calls") or not response.tool_calls):
        if messages and isinstance(messages[-1], ToolMessage):
            tool_name = messages[-1].name
            tool_content = messages[-1].content
            
            if tool_name == "ValidateAndSubmitInput":
                if "Validation Error" in tool_content:
                    response.content = f"Validation failed: {tool_content}"
                else:
                    response.content = "The form has been successfully validated and submitted. <form submitted=\"true\">"
            elif tool_name == "LogInteractionInput":
                response.content = "I have successfully extracted the interaction details and populated the form."
            elif tool_name == "EditInteractionInput":
                response.content = "I have updated the specified fields on the form."
            elif tool_name == "ClearFormFieldsInput":
                response.content = "I have successfully reset the form fields to default values."
            elif tool_name == "GetInteractionRecordsInput":
                response.content = f"Here are the interaction records found:\n\n{tool_content}"
            else:
                response.content = "I have completed the requested action."
    
    return {
        "messages": [response],
        "status": "agent_thinking"
    }

def tools_node(state: AgentState):
    import copy
    messages = state.get("messages", [])
    form_state = copy.deepcopy(state.get("form_state", get_initial_form_state()))
    logs = state.get("logs", []).copy()
    
    last_message = messages[-1]
    tool_messages = []
    
    if not hasattr(last_message, "tool_calls") or not last_message.tool_calls:
        return {"status": "idle"}
    
    # Sort tool calls so LogInteractionInput always runs BEFORE ValidateAndSubmitInput
    TOOL_ORDER = {
        "LogInteractionInput": 0,
        "EditInteractionInput": 1,
        "ClearFormFieldsInput": 2,
        "ValidateAndSubmitInput": 3,
        "GetInteractionRecordsInput": 4,
    }
    sorted_tool_calls = sorted(
        last_message.tool_calls,
        key=lambda tc: TOOL_ORDER.get(tc["name"], 99)
    )
        
    for tool_call in sorted_tool_calls:
        name = tool_call["name"]
        raw_args = tool_call["args"]
        tool_call_id = tool_call["id"]
        
        # Sanitize args: LLM sometimes sends string "null" instead of JSON null
        args = {}
        for k, v in raw_args.items():
            # Convert string "null" / "None" / empty string to None
            if isinstance(v, str) and v.lower() in ("null", "none", ""):
                args[k] = None
            # Clean lists: remove "null"/"none" string entries
            elif isinstance(v, list):
                cleaned = [item for item in v if not (isinstance(item, str) and item.lower() in ("null", "none", ""))]
                args[k] = cleaned if cleaned else None
            else:
                args[k] = v
        
        # Normalize sentiment to title case if present
        if args.get("sentiment") and isinstance(args["sentiment"], str):
            s = args["sentiment"].strip().capitalize()
            if s not in ("Positive", "Neutral", "Negative"):
                args["sentiment"] = None
            else:
                args["sentiment"] = s
                
        # Normalize interaction_type to title case if present
        if args.get("interaction_type") and isinstance(args["interaction_type"], str):
            t = args["interaction_type"].strip().capitalize()
            if t not in ("Meeting", "Call", "Email"):
                args["interaction_type"] = None
            else:
                args["interaction_type"] = t
        
        logs.append(f"System: Invoking tool '{name}' with arguments: {json.dumps(args)}")
        
        if name == "LogInteractionInput":
            # Reset form state to start fresh and prevent stale details from previous logs
            fresh_state = get_initial_form_state()
            updated_keys = []
            for key, val in args.items():
                if val is not None:
                    # Special check: samples list needs mapping from pydantic Model/Dict
                    if key == "samples" and isinstance(val, list):
                        fresh_state[key] = parse_samples_list(val)
                    elif key == "sentiment" and isinstance(val, str):
                        fresh_state[key] = val.capitalize() if val else ""
                    else:
                        fresh_state[key] = val
                    updated_keys.append(key)
            form_state = fresh_state
            result_str = f"Form updated successfully for: {', '.join(updated_keys)}"
            logs.append(f"Success: Updated form fields: {', '.join(updated_keys)}")
            
        elif name == "EditInteractionInput":
            updated_keys = []
            for key, val in args.items():
                if val is not None:
                    if key == "samples" and isinstance(val, list):
                        form_state[key] = parse_samples_list(val)
                    elif key == "sentiment" and isinstance(val, str):
                        form_state[key] = val.capitalize() if val else ""
                    else:
                        form_state[key] = val
                    updated_keys.append(key)
            result_str = f"Form fields edited: {', '.join(updated_keys)}"
            logs.append(f"Success: Edited form fields: {', '.join(updated_keys)}")
            
        elif name == "ClearFormFieldsInput":
            # Reset all keys
            for key in ["hcp_name", "interaction_type", "date", "time", "attendees", "topics", "materials", "samples", "sentiment", "outcomes", "follow_up"]:
                if key in ["attendees", "topics", "materials", "samples"]:
                    form_state[key] = []
                else:
                    form_state[key] = ""
            form_state["submitted"] = False
            result_str = "Form cleared successfully."
            logs.append("Success: Reset form fields to defaults.")
            
        elif name == "ValidateAndSubmitInput":
            missing = []
            if not form_state.get("hcp_name"):
                missing.append("HCP Name")
            if not form_state.get("interaction_type"):
                missing.append("Interaction Type")
            if not form_state.get("date"):
                missing.append("Date")
                
            if missing:
                result_str = f"Validation Error: Missing required fields: {', '.join(missing)}"
                logs.append(f"Error: Submission validation failed. Missing: {', '.join(missing)}")
            else:
                saved_doc = save_interaction(form_state)
                form_state["submitted"] = True
                result_str = f"Form submitted successfully. Database ID: {saved_doc['_id']}"
                logs.append(f"Success: Form submitted and saved. Document ID: {saved_doc['_id']}")
                
        elif name == "GetInteractionRecordsInput":
            hcp = args.get("hcp_name")
            try:
                records = search_interactions_by_hcp(hcp)
                if not records:
                    result_str = f"No submitted interaction records found for HCP name like '{hcp}'."
                else:
                    formatted_records = []
                    for idx, record in enumerate(records, 1):
                        samples_list = record.get('samples', [])
                        samples_strs = []
                        for s in samples_list:
                            name_val = s.get('name', 'N/A')
                            qty_val = s.get('quantity', 1)
                            samples_strs.append(f"{name_val}(Qty:{qty_val})")
                        samples_formatted = ", ".join(samples_strs)

                        r_str = (
                            f"Record #{idx}:\n"
                            f"  HCP Name: {record.get('hcp_name', 'N/A')}\n"
                            f"  Type: {record.get('interaction_type', 'N/A')}\n"
                            f"  Date: {record.get('date', 'N/A')} {record.get('time', 'N/A')}\n"
                            f"  Attendees: {', '.join(record.get('attendees', []))}\n"
                            f"  Topics: {', '.join(record.get('topics', []))}\n"
                            f"  Materials: {', '.join(record.get('materials', []))}\n"
                            f"  Samples: {samples_formatted}\n"
                            f"  Sentiment: {record.get('sentiment', 'N/A')}\n"
                            f"  Outcomes: {record.get('outcomes', 'N/A')}\n"
                            f"  Follow-up: {record.get('follow_up', 'N/A')}\n"
                        )
                        formatted_records.append(r_str)
                    result_str = "\n".join(formatted_records)
                logs.append(f"Success: Retrieved {len(records)} interaction records for HCP '{hcp}'")
            except Exception as e:
                result_str = f"Error retrieving records: {str(e)}"
                logs.append(f"Error: Failed to retrieve records for HCP '{hcp}': {str(e)}")
            
        else:
            result_str = f"Error: Tool '{name}' is not recognized."
            logs.append(f"Error: Unknown tool name '{name}' called.")
            
        tool_messages.append(ToolMessage(content=result_str, tool_call_id=tool_call_id, name=name))
        
    return {
        "messages": tool_messages,
        "form_state": form_state,
        "logs": logs,
        "status": "tools_completed"
    }

def should_continue(state: AgentState):
    messages = state.get("messages", [])
    last_message = messages[-1]
    if hasattr(last_message, "tool_calls") and last_message.tool_calls:
        return "tools"
    return END

# Build State Graph
workflow = StateGraph(AgentState)

workflow.add_node("agent", agent_node)
workflow.add_node("tools", tools_node)

workflow.set_entry_point("agent")

workflow.add_conditional_edges(
    "agent",
    should_continue,
    {
        "tools": "tools",
        END: END
    }
)
workflow.add_edge("tools", "agent")

# Compile graph
agent_app = workflow.compile()

async def event_generator(user_message: str, history: list, current_form_state: dict):
    from langchain_core.messages import HumanMessage, AIMessage
    
    # Reconstruct message history
    messages = []
    for msg in history:
        if msg.get("role") == "user":
            messages.append(HumanMessage(content=msg.get("content", "")))
        elif msg.get("role") == "assistant":
            messages.append(AIMessage(content=msg.get("content", "")))
            
    messages.append(HumanMessage(content=user_message))
    
    inputs = {
        "messages": messages,
        "form_state": current_form_state or get_initial_form_state(),
        "logs": [],
        "status": "init"
    }
    
    last_log_count = 0
    final_form_state = inputs["form_state"]
    final_message = ""
    
    yield "event: log\ndata: Initializing LangGraph agent workflow...\n\n"
    
    try:
        async for chunk in agent_app.astream(inputs, stream_mode="updates"):
            # chunk is a dict like: {"agent": {...}} or {"tools": {...}}
            node_name = list(chunk.keys())[0]
            node_output = chunk[node_name]
            
            # Check for new logs
            logs = node_output.get("logs", [])
            if len(logs) > last_log_count:
                for new_log in logs[last_log_count:]:
                    yield f"event: log\ndata: {new_log}\n\n"
                last_log_count = len(logs)
                
            # Check for form state updates
            if "form_state" in node_output:
                final_form_state = node_output["form_state"]
                # Send intermediate state updates
                form_json = json.dumps(final_form_state)
                yield f"event: state\ndata: {form_json}\n\n"
                
            # Check for messages
            if "messages" in node_output:
                last_msg = node_output["messages"][-1]
                # If it's an AIMessage and contains text (and not just tool calls)
                if isinstance(last_msg, AIMessage) and last_msg.content:
                    final_message = last_msg.content
                    
            yield f"event: log\ndata: Node '{node_name}' completed execution.\n\n"
            
        # Send final updates
        form_json = json.dumps(final_form_state)
        yield f"event: state\ndata: {form_json}\n\n"
        # SSE streams require data to be a string. We JSON-serialize the final message to safely escape newlines/markdown.
        yield f"event: msg\ndata: {json.dumps(final_message)}\n\n"
        yield "event: done\ndata: {}\n\n"
        
    except Exception as e:
        import traceback
        error_details = traceback.format_exc()
        yield f"event: log\ndata: Error occurred in agent execution: {str(e)}\n\n"
        yield f"event: log\ndata: {error_details}\n\n"
        yield "event: done\ndata: {}\n\n"

