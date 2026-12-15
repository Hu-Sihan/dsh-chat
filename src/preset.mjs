// This module belongs exclusively to the preset scope.
export const name = 'dsh-chat-preset'
export const inject = ['tools', 'systemPrompt', 'dshChatPolicy']

export function apply(ctx) {
  ctx.effect(() => ctx.tools.restrict({ allow: [] }))
  ctx.effect(() => ctx.tools.guard(() => 'Chat 模式禁止执行工具'))
  // A scoped executor only accepts a batch admitted by this turn's Chat stream.
  ctx.effect(()=>ctx.tools.setExecutor({
    describe(tools){
      if(tools.length)throw Error('Chat 不允许注入额外工具')
      return {schemas:[]}
    },
    execute:input=>ctx.dshChatPolicy.execute(input),
  }))
  ctx.effect(() => ctx.systemPrompt.suppressRuntimeContext())
  // The Host marks cwd as required and refreshes it after assembly. Shadow
  // its registration only in the Chat scope before both projection passes.
  ctx.effect(() => ctx.systemPrompt.context({
    name: 'working-directory:current',
    order: ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY'),
    text: '',
    required: false,
  }))
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'deployment:persona-prefix',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
    complete: true,
    interpolate: false,
    text: ({ agent }) => ctx.dshChatPolicy.prompt(agent),
  }))
}
