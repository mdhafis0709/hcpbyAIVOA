import os
import copy
from pymongo import MongoClient
from dotenv import load_dotenv

# Load env variables
load_dotenv()

MONGODB_URL = os.getenv("MONGODB_URL")
if not MONGODB_URL:
    raise ValueError("MONGODB_URL not found in environment variables")

client = MongoClient(MONGODB_URL)
db = client["hcp_database"]

# Collections
interactions_col = db["hcp_interactions"]

def save_interaction(form_state: dict):
    # Deep copy so PyMongo's _id injection never touches the original dict
    clean_doc = copy.deepcopy({k: v for k, v in form_state.items() if k != "_id"})
    result = interactions_col.insert_one(clean_doc)
    # Return a plain-dict safe copy with _id as string
    clean_doc["_id"] = str(result.inserted_id)
    return clean_doc

def get_all_interactions():
    # Sort by insertion order descending (newest first)
    interactions = list(interactions_col.find({}).sort("_id", -1))
    for item in interactions:
        item["_id"] = str(item["_id"])
        # Ensure all list fields are present and are lists
        for list_field in ["attendees", "topics", "materials", "samples"]:
            if not isinstance(item.get(list_field), list):
                item[list_field] = []
    return interactions

def search_interactions_by_hcp(hcp_name: str):
    if not hcp_name:
        return get_all_interactions()
    # Case-insensitive partial regex match for doctor/HCP name
    query = {"hcp_name": {"$regex": hcp_name, "$options": "i"}}
    interactions = list(interactions_col.find(query).sort("_id", -1))
    for item in interactions:
        item["_id"] = str(item["_id"])
        for list_field in ["attendees", "topics", "materials", "samples"]:
            if not isinstance(item.get(list_field), list):
                item[list_field] = []
    return interactions

