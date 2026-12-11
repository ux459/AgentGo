export interface Persona {
  id: string;
  name: string;
  traits: string[];
  /** 说话风格 */
  style: string;
  /** 梗库引用范围 */
  memes: string[];
  /** 底线：不攻击真实个人、不编造他人隐私、不泄露项目敏感信息 */
  boundaries: string[];
}

export interface PeopleTalkInput {
  persona: string;
  message: string;
  /** 让它知道在吐槽什么 */
  context?: string;
}

export interface PeopleTalkOutput {
  persona: string;
  reply: string;
}

export interface People {
  personas(): Persona[];
  talk(input: PeopleTalkInput, ctx: { signal: AbortSignal; caller?: string }): Promise<PeopleTalkOutput>;
}
