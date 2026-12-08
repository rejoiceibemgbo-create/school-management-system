
import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { verifySessionToken } from '@/lib/auth-session';

const SCHOOL_ID = 'sch_happy_home';

type AuthenticatedUser = {
  id: string;
  school_id: string;
  full_name: string;
  role: string;
  assigned_class_id?: string | null;
  status: string;
};

async function getAuthenticatedUser(request: NextRequest) {
  const token = request.cookies.get('school_session')?.value;

  if (!token) {
    return {
      user: null,
      error: 'You must log in to access scores.',
      status: 401,
    };
  }

  const session = verifySessionToken(token);

  if (!session || session.schoolId !== SCHOOL_ID) {
    return {
      user: null,
      error: 'Your session is invalid or has expired. Please log in again.',
      status: 401,
    };
  }

  const { data, error } = await supabase
    .from('users')
    .select('*')
    .eq('id', session.userId)
    .eq('school_id', session.schoolId)
    .maybeSingle();

  if (error || !data) {
    return {
      user: null,
      error: 'Your user account could not be verified.',
      status: 401,
    };
  }

  const user = data as AuthenticatedUser;

  if (user.status !== 'active') {
    return {
      user: null,
      error: 'Your account is not active.',
      status: 403,
    };
  }

  return {
    user,
    error: null,
    status: 200,
  };
}

// Load every class assigned to a teacher.
async function getTeacherAssignedClasses(
  user: AuthenticatedUser
): Promise<string[]> {
  const { data: assignments, error: assignmentError } = await supabase
    .from('teacher_class_assignments')
    .select('class_id')
    .eq('school_id', SCHOOL_ID)
    .eq('teacher_id', user.id);

  if (assignmentError) {
    throw assignmentError;
  }

  let assignedClassIds = [
    ...new Set(
      (assignments || [])
        .map((assignment) => assignment.class_id)
        .filter(Boolean)
    ),
  ];

  // Migrate the old single-class assignment if necessary.
  if (assignedClassIds.length === 0 && user.assigned_class_id) {
    const { error } = await supabase
      .from('teacher_class_assignments')
      .upsert(
        {
          school_id: SCHOOL_ID,
          teacher_id: user.id,
          class_id: user.assigned_class_id,
        },
        {
          onConflict: 'school_id,teacher_id,class_id',
          ignoreDuplicates: true,
        }
      );

    if (error) throw error;

    assignedClassIds = [user.assigned_class_id];
  }

  // Retain support for older class records.
  if (assignedClassIds.length === 0) {
    const { data: legacyClasses, error } = await supabase
      .from('classes')
      .select('id')
      .eq('school_id', user.school_id)
      .eq('class_teacher_id', user.id);

    if (error) throw error;

    assignedClassIds = [
      ...new Set((legacyClasses || []).map((item) => item.id)),
    ];

    if (assignedClassIds.length > 0) {
      const legacyAssignments = assignedClassIds.map((classId) => ({
        school_id: SCHOOL_ID,
        teacher_id: user.id,
        class_id: classId,
      }));

      const { error: migrationError } = await supabase
        .from('teacher_class_assignments')
        .upsert(legacyAssignments, {
          onConflict: 'school_id,teacher_id,class_id',
          ignoreDuplicates: true,
        });

      if (migrationError) throw migrationError;
    }
  }

  return assignedClassIds;
}

function isAdmin(user: AuthenticatedUser) {
  return (
    user.role === 'school_admin' ||
    user.role === 'super_admin'
  );
}

// Calculate grades and remarks consistently.
function calculateGradeAndRemark(score: number) {
  if (score >= 80) {
    return { grade: 'A', remark: 'Excellent' };
  }

  if (score >= 70) {
    return { grade: 'B', remark: 'Very Good' };
  }

  if (score >= 60) {
    return { grade: 'C', remark: 'Good' };
  }

  if (score >= 50) {
    return { grade: 'D', remark: 'Fair' };
  }

  if (score >= 40) {
    return { grade: 'E', remark: 'Poor' };
  }

  return { grade: 'F', remark: 'Very Poor' };
}

// GET SCORES
export async function GET(request: NextRequest) {
  try {
    const auth = await getAuthenticatedUser(request);

    if (!auth.user) {
      return NextResponse.json(
        { error: auth.error },
        { status: auth.status }
      );
    }

    const user = auth.user;
    const admin = isAdmin(user);

    if (!admin && user.role !== 'class_teacher') {
      return NextResponse.json(
        { error: 'You are not authorised to access Score Entry.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);

    const sessionId = searchParams.get('sessionId');
    const termId = searchParams.get('termId');
    const requestedClassId = searchParams.get('classId');
    const subjectId = searchParams.get('subjectId');
    const studentId = searchParams.get('studentId');

    let assignedClassIds: string[] = [];

    if (user.role === 'class_teacher') {
      assignedClassIds = await getTeacherAssignedClasses(user);

      if (assignedClassIds.length === 0) {
        return NextResponse.json(
          { error: 'No classes have been assigned to your account.' },
          { status: 403 }
        );
      }

      if (
        requestedClassId &&
        requestedClassId !== 'all' &&
        !assignedClassIds.includes(requestedClassId)
      ) {
        return NextResponse.json(
          {
            error: 'You can only access results for your assigned classes.',
          },
          { status: 403 }
        );
      }
    }

    const classId =
      requestedClassId && requestedClassId !== 'all'
        ? requestedClassId
        : null;

    let scoresQuery = supabase
      .from('scores')
      .select('*')
      .eq('school_id', user.school_id);

    if (sessionId) {
      scoresQuery = scoresQuery.eq('session_id', sessionId);
    }

    if (termId) {
      scoresQuery = scoresQuery.eq('term_id', termId);
    }

    if (user.role === 'class_teacher') {
      if (classId) {
        scoresQuery = scoresQuery.eq('class_id', classId);
      } else {
        scoresQuery = scoresQuery.in('class_id', assignedClassIds);
      }
    } else if (classId) {
      scoresQuery = scoresQuery.eq('class_id', classId);
    }

    if (subjectId) {
      scoresQuery = scoresQuery.eq('subject_id', subjectId);
    }

    if (studentId) {
      scoresQuery = scoresQuery.eq('student_id', studentId);
    }

    const { data: scores, error: scoresError } = await scoresQuery;

    if (scoresError) throw scoresError;

    // Return the student score-entry list for a selected class and subject.
    if (classId && subjectId) {
      const { data: students, error: studentsError } = await supabase
        .from('students')
        .select(
          'id, admission_number, first_name, last_name, middle_name, gender'
        )
        .eq('school_id', user.school_id)
        .eq('class_id', classId)
        .eq('status', 'active')
        .order('last_name', { ascending: true });

      if (studentsError) throw studentsError;

      let isLocked = false;

      if (termId) {
        const { data: term, error: termError } = await supabase
          .from('academic_terms')
          .select('is_locked')
          .eq('id', termId)
          .maybeSingle();

        if (termError) throw termError;

        isLocked = term?.is_locked || false;
      }

      const studentScoreEntries = (students || []).map((student) => {
        const existingScore = (scores || []).find(
          (score) =>
            score.student_id === student.id &&
            score.subject_id === subjectId
        );

        const homework = Number(existingScore?.homework ?? 0);
        const test1 = Number(existingScore?.test1 ?? 0);
        const test2 = Number(existingScore?.test2 ?? 0);
        const exam = Number(existingScore?.exam ?? 0);

        // CA = Homework (10) + Test 1 (10) + Test 2 (20).
        const caTotal = Number(
          (homework + test1 + test2).toFixed(1)
        );

        // Overall Total = CA (40) + Exam (60).
        const overallTotal = Number(
          (caTotal + exam).toFixed(1)
        );

        const { grade, remark } = existingScore
          ? calculateGradeAndRemark(overallTotal)
          : { grade: '-', remark: '-' };

        return {
          studentId: student.id,
          admissionNumber: student.admission_number,

          studentName: `${student.last_name} ${student.first_name} ${
            student.middle_name || ''
          }`.trim(),

          gender: student.gender,

          scoreId: existingScore?.id || null,

          homework,
          test1,
          test2,
          caTotal,
          exam,
          overallTotal,

          grade,
          remark,

          status: existingScore?.status || 'draft',
          hasRecord: !!existingScore,
        };
      });

      return NextResponse.json({
        students: studentScoreEntries,
        isLocked,
        totalStudents: studentScoreEntries.length,
      });
    }

    return NextResponse.json({
      scores: (scores || []).map((score) => {
        const homework = Number(score.homework ?? 0);
        const test1 = Number(score.test1 ?? 0);
        const test2 = Number(score.test2 ?? 0);
        const exam = Number(score.exam ?? 0);

        const caTotal = Number(
          (homework + test1 + test2).toFixed(1)
        );

        const overallTotal = Number(
          (caTotal + exam).toFixed(1)
        );

        const { grade, remark } =
          calculateGradeAndRemark(overallTotal);

        return {
          id: score.id,
          schoolId: score.school_id,
          sessionId: score.session_id,
          termId: score.term_id,
          classId: score.class_id,
          studentId: score.student_id,
          subjectId: score.subject_id,
          homework,
          test1,
          test2,
          caTotal,
          exam,
          overallTotal,
          grade,
          remark,
          status: score.status,
          teacherId: score.teacher_id,
          updatedAt: score.updated_at,
        };
      }),
    });
  } catch (error) {
    console.error('Fetch scores error:', error);

    return NextResponse.json(
      { error: 'Failed to fetch scores' },
      { status: 500 }
    );
  }
}

// SAVE AND SUBMIT SCORES
export async function POST(request: NextRequest) {
  try {
    const auth = await getAuthenticatedUser(request);

    if (!auth.user) {
      return NextResponse.json(
        { error: auth.error },
        { status: auth.status }
      );
    }

    const user = auth.user;
    const admin = isAdmin(user);

    if (!admin && user.role !== 'class_teacher') {
      return NextResponse.json(
        { error: 'You are not authorised to edit or submit scores.' },
        { status: 403 }
      );
    }

    const body = await request.json();

    const {
      sessionId,
      termId,
      classId,
      subjectId,
      scores,
      status = 'draft',
    } = body;

    if (!sessionId || !termId || !classId || !subjectId) {
      return NextResponse.json(
        {
          error: 'Session, Term, Class, and Subject are required.',
        },
        { status: 400 }
      );
    }

    if (status !== 'draft' && status !== 'submitted') {
      return NextResponse.json(
        { error: 'Invalid score submission status.' },
        { status: 400 }
      );
    }

    // Admins can edit existing results but cannot submit them.
    if (admin && status === 'submitted') {
      return NextResponse.json(
        {
          error: 'School Admins can edit scores but cannot submit results.',
        },
        { status: 403 }
      );
    }

    if (!Array.isArray(scores) || scores.length === 0) {
      return NextResponse.json(
        { error: 'No scores provided.' },
        { status: 400 }
      );
    }

    let assignedClassIds: string[] = [];

    if (user.role === 'class_teacher') {
      assignedClassIds = await getTeacherAssignedClasses(user);

      if (assignedClassIds.length === 0) {
        return NextResponse.json(
          { error: 'No classes have been assigned to your account.' },
          { status: 403 }
        );
      }

      if (!assignedClassIds.includes(classId)) {
        return NextResponse.json(
          {
            error: 'You can only edit or submit results for your assigned classes.',
          },
          { status: 403 }
        );
      }
    }

    // Confirm that the selected class belongs to this school.
    const { data: schoolClass, error: classError } = await supabase
      .from('classes')
      .select('id, name')
      .eq('id', classId)
      .eq('school_id', user.school_id)
      .maybeSingle();

    if (classError) throw classError;

    if (!schoolClass) {
      return NextResponse.json(
        {
          error: 'The selected class does not belong to your school.',
        },
        { status: 403 }
      );
    }

    // Confirm that the selected term exists and is not locked.
    const { data: term, error: termError } = await supabase
      .from('academic_terms')
      .select('is_locked')
      .eq('id', termId)
      .maybeSingle();

    if (termError) throw termError;

    if (!term) {
      return NextResponse.json(
        {
          error: 'The selected academic term could not be found.',
        },
        { status: 404 }
      );
    }

    if (term.is_locked) {
      return NextResponse.json(
        {
          error: 'This term is locked. Scores cannot be modified.',
        },
        { status: 403 }
      );
    }

    // Validate student IDs and prevent duplicate entries.
    const studentIds = scores.map(
      (entry: any) => entry.studentId
    );

    if (
      studentIds.some(
        (id: unknown) => typeof id !== 'string' || !id
      ) ||
      new Set(studentIds).size !== studentIds.length
    ) {
      return NextResponse.json(
        {
          error: 'The score list contains an invalid or duplicate student.',
        },
        { status: 400 }
      );
    }

    // Confirm that every student belongs to the selected class.
    const { data: validStudents, error: studentError } = await supabase
      .from('students')
      .select('id')
      .eq('school_id', user.school_id)
      .eq('class_id', classId)
      .eq('status', 'active')
      .in('id', studentIds);

    if (studentError) throw studentError;

    if (!validStudents || validStudents.length !== studentIds.length) {
      return NextResponse.json(
        {
          error: 'One or more students do not belong to the selected class.',
        },
        { status: 403 }
      );
    }

    // Get existing records for the selected students.
    const { data: existingRecords, error: recordsError } = await supabase
      .from('scores')
      .select('id, student_id, status, teacher_id')
      .eq('school_id', user.school_id)
      .eq('session_id', sessionId)
      .eq('term_id', termId)
      .eq('class_id', classId)
      .eq('subject_id', subjectId)
      .in('student_id', studentIds);

    if (recordsError) throw recordsError;

    const existingScoreMap = new Map(
      (existingRecords || []).map((record) => [
        record.student_id,
        record,
      ])
    );

    // Admins can only edit records that already exist.
    const scoresToSave = admin
      ? scores.filter((entry: any) =>
          existingScoreMap.has(entry.studentId)
        )
      : scores;

    if (scoresToSave.length === 0) {
      return NextResponse.json(
        {
          error: 'There are no existing results available for the Admin to correct. Class Teachers must enter the initial scores.',
        },
        { status: 403 }
      );
    }

    let savedCount = 0;

    for (const entry of scoresToSave) {
      const studentId = entry.studentId;
      const existingScore = existingScoreMap.get(studentId);

      const homework = Math.min(
        10,
        Math.max(0, Number(entry.homework) || 0)
      );

      const test1 = Math.min(
        10,
        Math.max(0, Number(entry.test1) || 0)
      );

      const test2 = Math.min(
        20,
        Math.max(0, Number(entry.test2) || 0)
      );

      const exam = Math.min(
        60,
        Math.max(0, Number(entry.exam) || 0)
      );

      const caTotal = Number(
        (homework + test1 + test2).toFixed(1)
      );

      const overallTotal = Number(
        (caTotal + exam).toFixed(1)
      );

      // This function is synchronous, so do not use await.
      const { grade, remark } =
        calculateGradeAndRemark(overallTotal);

      const recordStatus = admin
        ? existingScore!.status
        : status === 'submitted'
          ? 'submitted'
          : 'draft';
const scoreRecord = {
  school_id: user.school_id,
  session_id: sessionId,
  term_id: termId,
  class_id: classId,
  student_id: studentId,
  subject_id: subjectId,
  homework,
  test1,
  test2,
  exam,
  grade,
  remark,
  status: recordStatus,
  teacher_id: admin
    ? existingScore!.teacher_id
    : user.id,
  updated_at: new Date().toISOString(),
};
      let saveError;

      if (existingScore) {
        const result = await supabase
          .from('scores')
          .update(scoreRecord)
          .eq('id', existingScore.id)
          .eq('school_id', user.school_id)
          .eq('session_id', sessionId)
          .eq('term_id', termId)
          .eq('class_id', classId)
          .eq('student_id', studentId)
          .eq('subject_id', subjectId);

        saveError = result.error;
      } else {
        if (admin) {
          continue;
        }

        const result = await supabase
          .from('scores')
          .insert({
            ...scoreRecord,
            id: `scr_${Date.now()}_${Math.random()
              .toString(36)
              .substring(2, 7)}`,
          });

        saveError = result.error;
      }

      if (saveError) throw saveError;

      savedCount++;
    }

    if (savedCount === 0) {
      return NextResponse.json(
        { error: 'No score records were saved.' },
        { status: 400 }
      );
    }

    const [{ data: subject }, { data: savedClass }] =
      await Promise.all([
        supabase
          .from('subjects')
          .select('name')
          .eq('id', subjectId)
          .eq('school_id', user.school_id)
          .maybeSingle(),

        supabase
          .from('classes')
          .select('name')
          .eq('id', classId)
          .eq('school_id', user.school_id)
          .maybeSingle(),
      ]);

    // Only Class Teachers can submit results for approval.
    if (
      user.role === 'class_teacher' &&
      status === 'submitted' &&
      savedCount > 0
    ) {
      const {
        data: existingApproval,
        error: approvalCheckError,
      } = await supabase
        .from('result_approvals')
        .select('id')
        .eq('school_id', user.school_id)
        .eq('session_id', sessionId)
        .eq('term_id', termId)
        .eq('class_id', classId)
        .eq('subject_id', subjectId)
        .eq('status', 'pending')
        .limit(1)
        .maybeSingle();

      if (approvalCheckError) throw approvalCheckError;

      if (existingApproval) {
        const { error } = await supabase
          .from('result_approvals')
          .update({
            submitted_by: user.id,
            submitted_at: new Date().toISOString(),
          })
          .eq('id', existingApproval.id)
          .eq('school_id', user.school_id);

        if (error) throw error;
      } else {
        const { error } = await supabase
          .from('result_approvals')
          .insert({
            id: `app_${Date.now()}_${Math.random()
              .toString(36)
              .substring(2, 7)}`,
            school_id: user.school_id,
            session_id: sessionId,
            term_id: termId,
            class_id: classId,
            subject_id: subjectId,
            status: 'pending',
            submitted_by: user.id,
            submitted_at: new Date().toISOString(),
          });

        if (error) throw error;
      }
    }

    const auditAction = admin
      ? 'ADMIN_EDIT_SCORES'
      : status === 'submitted'
        ? 'SUBMIT_SCORES'
        : 'SAVE_SCORES_DRAFT';

    const auditDetails = `${
      admin
        ? 'School Admin edited'
        : status === 'submitted'
          ? 'Submitted'
          : 'Saved draft'
    } scores for ${savedCount} student(s) in ${
      savedClass?.name || 'Class'
    } (${subject?.name || 'Subject'})`;

    const { error: auditError } = await supabase
      .from('audit_logs')
      .insert({
        id: `audit_${Date.now()}_${Math.random()
          .toString(36)
          .substring(2, 7)}`,
        school_id: user.school_id,
        user_id: user.id,
        user_name: user.full_name || 'School User',
        action: auditAction,
        entity_type: 'score',
        entity_id: `${classId}_${subjectId}`,
        details: auditDetails,
      });

    if (auditError) {
      console.error('Score audit log failed:', auditError);
    }

    return NextResponse.json({
      success: true,
      message: `Successfully saved ${savedCount} score records.`,
      savedCount,
    });
  } catch (error) {
    console.error('Save scores error:', error);

    return NextResponse.json(
      {
        error: 'Failed to save scores. Please try again.',
      },
      { status: 500 }
    );
  }
}
