import json
import re
from pathlib import Path

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer


SOURCE = Path('labeled_occurrences_full.json')
OUTPUT = SOURCE.with_suffix('.en.json')
MODEL = Path.home() / '.cache/modelscope/hub/models/Tencent-Hunyuan/HY-MT1.5-1.8B'
CACHE = Path.home() / '.cache/occurrences-hy-mt1.5-1.8b.json'
HAN = re.compile(r'[\u3400-\u9fff]+')
LATIN = re.compile('[a-zA-Z]')
REVIEWED = {
    '用餐': 'Have a meal',
    '原函数': 'antiderivative',
    '使用电脑或平板处理任务': 'Use a computer or tablet to handle tasks',
    '完成日常出行': 'Complete daily travel',
    '步行或骑行出行': 'Walk or cycle',
    '到商店购物': 'Shop at a store',
    '清理桌面是用餐后必要步骤': 'Clearing the table is necessary after a meal.',
    '设备已携带': 'The user already has the device with them.',
    '设备已整理在手边': 'The equipment is organized and within reach.',
    '设备已整理就绪': 'The equipment is organized and ready.',
    '用餐准备物品可见': 'Items for the meal are visible.',
    '连接线缆是使用准备': 'Connecting the cables is part of preparing the device for use.',
    '待自然休息再整理': 'Wait for a natural break before tidying up.',
    '用餐时间长需预留': 'Allow extra time for a long meal.',
    '场景转换需自然停顿': 'A change of scene calls for a natural pause.',
    '注意方向是骑行任务': 'Keeping track of the direction is part of cycling.',
    '用餐后整理餐盘合理': 'It makes sense to clear the plates after a meal.',
    '用餐后自然休息': 'A natural break follows the meal.',
    '骑行后自然休息': 'A natural break follows the ride.',
    '用餐后可自然休息': 'After the meal is a natural time to take a break.',
    '无计划关联': 'Unrelated to the plan.',
    '整理设备符合计划': 'Organizing the equipment fits the plan.',
    '任务相关': 'Task-related',
    '多人用餐，需确认行程': 'Several people are dining together, so the itinerary needs to be confirmed.',
    '清理桌面是用餐后常规': 'Clearing the table is routine after a meal.',
    '清理桌面符合用餐后任务': 'Clearing the table is one of the tasks to do after a meal.',
    '清理桌面符合用餐后计划': 'Clearing the table fits the plan for after the meal.',
    '保持桌面整洁是用餐后要求': 'The table must be left clean after the meal.',
    '餐后可整理桌面，保持环境整洁。': 'You can clear the table after the meal to keep the area tidy.',
    '确认用餐后是否需要前往下一个地点，如展览或会议场所。': 'Check whether you need to go to another location after the meal, such as an exhibition or conference venue.',
    '用餐后可整理桌面，为后续使用电脑或平板处理任务做好准备。': 'After the meal, you can clear the table to make room to work on a computer or tablet.',
    '用餐中检查行程合理': 'It makes sense to check the itinerary during the meal.',
    '自然停顿可稍后提醒': 'The reminder can wait until a natural pause.',
    '骑行装备检查已覆盖': 'The cycling gear check has already been covered.',
    '照明检查符合骑行安全': 'Checking the lights helps keep the ride safe.',
    '记录当前任务状态，便于后续继续处理。': 'Record the current task status so you can resume it later.',
    '确保车灯正常工作，以便在夜间骑行时提供充足照明。': 'Make sure the bike lights work properly so you have enough light when riding at night.',
    '若需使用电脑或阅读，当前环境光线不足，建议寻找照明条件更好的场所。': 'It is too dark here to use a computer or read. Find a better-lit spot if you need to do either.',
    '确保所有设备（平板和笔记本）的电量充足，避免中途断电影响工作进度。': 'Make sure both the tablet and the laptop have enough charge to avoid interrupting your work.',
    '若计划中包含后续活动，可留意周围环境以确认是否需要提前收拾或准备移动。': 'If you have more activities planned, look around to see whether you need to pack up or get ready to move ahead of time.',
}


def annotations(rows):
    for row in rows:
        yield row, 'text'
        for judgment in row['profile_judgments'].values():
            yield judgment, 'reason'


def segments(value):
    if LATIN.search(value):
        return HAN.findall(value)
    return [value]


@torch.inference_mode()
def translate(phrases, translations):
    tokenizer = AutoTokenizer.from_pretrained(MODEL, local_files_only=True, padding_side='left')
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token
    model = AutoModelForCausalLM.from_pretrained(
        MODEL, dtype=torch.bfloat16, local_files_only=True
    ).to('cuda').eval()
    batch_size = 96
    for offset in range(0, len(phrases), batch_size):
        batch = phrases[offset:offset + batch_size]
        prompts = [tokenizer.apply_chat_template([
            {'role': 'user', 'content': 'Translate the following segment into English, without additional explanation.\n\n' + phrase}
        ], tokenize=False, add_generation_prompt=True) for phrase in batch]
        inputs = tokenizer(
            prompts, add_special_tokens=False, padding=True,
            return_token_type_ids=False, return_tensors='pt'
        ).to(model.device)
        outputs = model.generate(**inputs, max_new_tokens=96, do_sample=False,
                                 pad_token_id=tokenizer.pad_token_id)
        generated = outputs[:, inputs.input_ids.shape[1]:]
        results = tokenizer.batch_decode(generated, skip_special_tokens=True)
        for phrase, result, tokens in zip(batch, results, generated.tolist()):
            result = result.strip()
            if (not LATIN.search(result) or HAN.search(result) or '\n' in result
                    or tokenizer.eos_token_id not in tokens):
                print('Review:', repr(phrase), repr(result))
                continue
            translations[phrase] = result
        print(f'{offset + len(batch)}/{len(phrases)}')
        CACHE.write_text(json.dumps(translations, ensure_ascii=False, indent=2), encoding='utf-8')


def main():
    rows = json.loads(SOURCE.read_text(encoding='utf-8'))
    fields = [(obj, key) for obj, key in annotations(rows) if HAN.search(obj.get(key) or '')]
    phrases = {phrase for obj, key in fields for phrase in segments(obj[key])}
    translations = json.loads(CACHE.read_text(encoding='utf-8')) if CACHE.exists() else {}
    translations.update(REVIEWED)
    pending = sorted(phrases - translations.keys(), key=lambda phrase: (len(phrase), phrase))
    print(f'{len(fields)} fields, {len(phrases)} distinct phrases, {len(pending)} pending')
    if pending:
        translate(pending, translations)
    missing = phrases - translations.keys()
    if missing:
        raise ValueError(f'Missing translations: {missing}')
    for obj, key in fields:
        value = obj[key]
        if LATIN.search(value):
            obj[key] = HAN.sub(lambda match: translations[match.group()].rstrip('.'), value)
        else:
            obj[key] = translations[value]
    lines = [json.dumps(row, ensure_ascii=False, separators=(',', ':')) for row in rows]
    data = '[\n' + ',\n'.join(lines) + '\n]\n'
    if HAN.search(data):
        raise ValueError('Untranslated Chinese characters in output')
    OUTPUT.write_text(data, encoding='utf-8')
    print(f'Wrote {len(rows)} rows to {OUTPUT}')


if __name__ == '__main__':
    main()
