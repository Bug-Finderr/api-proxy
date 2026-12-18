"""Ask the proxy through one Python client library and print its reply: clients.py <case> <prompt>."""

import os
import sys

URL, TOKEN = os.environ["PROXY_URL"], os.environ["PROXY_TOKEN"]


def instructor_sdk(prompt):
    import instructor
    from openai import OpenAI

    client = instructor.from_openai(OpenAI(base_url=f"{URL}/v1", api_key=TOKEN, max_retries=0))
    # No response model: the mock's plain-text reply comes back as the raw completion.
    reply = client.chat.completions.create(
        model="gpt-x", response_model=None, messages=[{"role": "user", "content": prompt}]
    )
    return reply.choices[0].message.content


def litellm_sdk(prompt, model="openai/gpt-x", base="/v1"):
    import litellm

    litellm.telemetry = False
    reply = litellm.completion(
        model=model, api_base=f"{URL}{base}", api_key=TOKEN, num_retries=0, messages=[{"role": "user", "content": prompt}]
    )
    return reply.choices[0].message.content


def pydantic_ai(prompt):
    from pydantic_ai import Agent
    from pydantic_ai.models.openai import OpenAIChatModel
    from pydantic_ai.providers.openai import OpenAIProvider

    model = OpenAIChatModel("gpt-x", provider=OpenAIProvider(base_url=f"{URL}/v1", api_key=TOKEN))
    return Agent(model).run_sync(prompt).output


def llama_index(llm, prompt):
    from llama_index.core.llms import ChatMessage

    return llm.chat([ChatMessage(role="user", content=prompt)]).message.content


def llama_openai(prompt):
    from llama_index.llms.openai import OpenAI

    return llama_index(OpenAI(api_base=f"{URL}/v1", api_key=TOKEN, model="gpt-4o"), prompt)


def llama_anthropic(prompt):
    from llama_index.llms.anthropic import Anthropic

    # A model that takes no temperature: anthropic>=1.0 rejects the parameter.
    return llama_index(Anthropic(base_url=URL, api_key=TOKEN, model="claude-sonnet-5", max_tokens=16), prompt)


def llama_gemini(prompt):
    from google.genai import types
    from llama_index.llms.google_genai import GoogleGenAI

    llm = GoogleGenAI(
        api_key=TOKEN,
        model="gemini-2.5-flash",
        max_tokens=16,
        context_window=1_000_000,
        http_options=types.HttpOptions(base_url=URL),
    )
    return llama_index(llm, prompt)


CASES = {
    "instructor": instructor_sdk,
    "litellm": litellm_sdk,
    "litellm to OpenRouter": lambda p: litellm_sdk(p, model="openrouter/m", base="/api/v1"),
    "pydantic-ai": pydantic_ai,
    "llama-index openai": llama_openai,
    "llama-index anthropic": llama_anthropic,
    "llama-index google-genai": llama_gemini,
}

if __name__ == "__main__":
    print(CASES[sys.argv[1]](sys.argv[2]))
