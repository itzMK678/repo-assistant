
import {
    getToolDefinitions,
} from "./tool.definitions.js";

import {
    executeTool,
} from "./tool.executor.js";

import {
    AGENT_SYSTEM_PROMPT,
} from "./agent.prompt.js";

import {
    createAgentLimits,
    incrementIteration,
    incrementToolCall,
    checkExecutionTime,
} from "./agent.limits.js";

import {
    emitAgentEvent,
} from "./agent.events.js";

// Approximate context-size safeguards.
// These are character limits, NOT exact token limits.
const MAX_CONTEXT_CHARS = 24000;
const MAX_TOOL_RESULT_CHARS = 6000;

function serializeToolResult(result) {
    const serialized = JSON.stringify(result);

    if (serialized.length <= MAX_TOOL_RESULT_CHARS) {
        return serialized;
    }

    return JSON.stringify({
        truncated: true,
        message: "Tool output was shortened to reduce AI context size.",
        preview: serialized.slice(0, MAX_TOOL_RESULT_CHARS),
    });
}

function getMessageSize(messages) {
    return JSON.stringify(messages).length;
}

/**
 * Keeps the system promptschangi and original task.
 * Removes older completed assistant/tool interaction groups
 * if the conversation becomes too large.
 */
function compactMessages(messages) {
    if (messages.length <= 2) {
        return messages;
    }

    const fixedMessages = messages.slice(0, 2);
    const conversationMessages = messages.slice(2);

    const groups = [];
    let currentGroup = [];

    for (const message of conversationMessages) {
        // Each assistant response starts a new interaction group.
        if (
            message.role === "assistant" &&
            currentGroup.length > 0
        ) {
            groups.push(currentGroup);
            currentGroup = [];
        }

        currentGroup.push(message);
    }

    if (currentGroup.length > 0) {
        groups.push(currentGroup);
    }

    let compacted = [
        ...fixedMessages,
        ...groups.flat(),
    ];

    // Remove oldest completed groups while preserving the latest group.
    while (
        getMessageSize(compacted) > MAX_CONTEXT_CHARS &&
        groups.length > 1
    ) {
        groups.shift();

        compacted = [
            ...fixedMessages,
            ...groups.flat(),
        ];
    }

    return compacted;
}

export async function runAgentLoop({
    context,
    model,
}) {
    const limits = createAgentLimits();

    context.messages = [
        {
            role: "system",
            content: AGENT_SYSTEM_PROMPT,
        },
        {
            role: "user",
            content: context.task,
        },
    ];

    const tools = getToolDefinitions();

    while (true) {
        checkExecutionTime(limits);
        incrementIteration(limits);

        context.iteration = limits.iterations;

        // Reduce accumulated context before every model request.
        context.messages = compactMessages(context.messages);

        const messageChars = getMessageSize(context.messages);
        const toolChars = JSON.stringify(tools).length;

        emitAgentEvent({
            sessionId: context.sessionId,
            type: "iteration_started",
            data: {
                iteration: limits.iterations,
                messageChars,
                toolDefinitionChars: toolChars,
            },
        });

        const response = await model.generate({
            messages: context.messages,
            tools,
        });

        const message =
            response?.choices?.[0]?.message;

        if (!message) {
            throw new Error(
                "Model returned an invalid response"
            );
        }

        context.messages.push(message);

        const toolCalls = message.tool_calls || [];

        if (toolCalls.length === 0) {
            emitAgentEvent({
                sessionId: context.sessionId,
                type: "agent_completed",
                data: {
                    finalMessage: message.content || "",
                    iterations: limits.iterations,
                    toolCalls: limits.toolCalls,
                },
            });

            return {
                success: true,
                finalMessage: message.content || "",
                iterations: limits.iterations,
                toolCalls: limits.toolCalls,
            };
        }

        for (const toolCall of toolCalls) {
            checkExecutionTime(limits);
            incrementToolCall(limits);

            const name = toolCall?.function?.name;

            const rawArguments =
                toolCall?.function?.arguments || "{}";

            let args;

            try {
                args =
                    typeof rawArguments === "string"
                        ? JSON.parse(rawArguments)
                        : rawArguments;
            } catch {
                throw new Error(
                    `Invalid JSON arguments for tool ${name}`
                );
            }

            emitAgentEvent({
                sessionId: context.sessionId,
                type: "tool_started",
                data: {
                    tool: name,
                    arguments: args,
                },
            });

            let result;

            try {
                result = await executeTool({
                    name,
                    arguments: args,
                    context,
                    limits,
                });
            } catch (error) {
                result = {
                    success: false,
                    error: error.message,
                };
            }

            emitAgentEvent({
                sessionId: context.sessionId,
                type: "tool_finished",
                data: {
                    tool: name,
                    success: result.success !== false,
                    result,
                },
            });

            context.toolResults.push({
                tool: name,
                arguments: args,
                result,
            });

            // Keep the tool response small in the model conversation.
            context.messages.push({
                role: "tool",
                tool_call_id: toolCall.id,
                content: serializeToolResult(result),
            });
        }
    }
}
